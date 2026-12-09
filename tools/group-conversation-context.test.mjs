import test from 'node:test';
import assert from 'node:assert/strict';
import {recentGroupActivity,recentGroupMessages} from '../dist/host/group-conversation-context.js';
import {companionContext} from '../dist/host/companion-personality.js';
import {conversationEvidence} from '../dist/host/dialogue-evidence.js';

function fixture(){
  const now=Date.now(),at=new Date(now).toISOString();
  const event=(id,type,source,payload,causationId,actorId)=>({eventId:id,type,source,payload,causationId,actorId,occurredAt:at});
  const state={events:[event('q','social.message','qq',{scene:'group',groupId:'g',messageId:'old-message',text:'我喜欢面条'},undefined,'qq-member:friend'),
    event('u','conversation.user','qq-group',{groupId:'g',sourceIds:['q'],text:'我喜欢面条'},'q','qq-member:friend'),
    event('a','conversation.assistant','qq-group',{groupId:'g',text:'本鱼爱白饭'},'u'),
    event('r-event','action.receipt','outbox',{actionId:'send'},'r')],
    actions:[{id:'send',actionType:'qq.send',sourceIds:['q'],parameters:{scene:'group',content:'本鱼爱白饭'},status:'COMPLETED',receiptId:'r'}],
    receipts:[{receiptId:'r',actionId:'send',status:'COMPLETED',details:{kind:'qq.send',messageId:'delivered'}}],invalidSources:{}};
  return {state,now};
}

test('group experience retains the companion, group member, channel, and delivery evidence',()=>{
  const {state,now}=fixture(),[item]=recentGroupActivity(state,now);
  assert.equal(item.speaker,'大肥鱼');assert.equal(item.channel,'qq-group');assert.equal(item.delivery,'已确认发送');
  assert.equal(item.heard[0].actorId,'qq-member:friend');assert.equal(item.heard[0].text,'我喜欢面条');
  assert.deepEqual(item.sourceIds,['a','u','q','r-event']);
  const context=companionContext({legacy:{config:{}},humanity:{},life:state},now);
  assert.equal(context.groupActivity[0].text,'本鱼爱白饭');
});

test('drafts and unknown sends cannot masquerade as delivered speech',()=>{
  const {state,now}=fixture();
  for(const status of ['PENDING','UNKNOWN','FAILED','CANCELLED']){
    state.actions[0].status=status;
    assert.deepEqual(recentGroupActivity(state,now),[]);
    assert.equal(recentGroupMessages(state,now)[0].text,'我喜欢面条');
  }
});

test('a merged send is one recalled message with both sources and a verified receipt',()=>{
  const {state,now}=fixture();
  for(const event of state.events.slice(0,3)){
    state.events.push({...event,eventId:event.eventId+'2',causationId:event.causationId&&event.causationId+'2',
      payload:{...event.payload,text:event.eventId==='a'?'也尝一下面条':'有空来吃',...(event.eventId==='u'?{sourceIds:['q2']}:{}),
        ...(event.eventId==='q'?{messageId:'new-message'}:{})}});
  }
  const action=state.actions[0];
  action.sourceIds=['q2','q'];
  action.parameters.content='本鱼爱白饭\n也尝一下面条';
  action.parameters.replyTo='new-message';
  action.parameters.groupReplyParts=[{sourceEventId:'q',text:'本鱼爱白饭'},{sourceEventId:'q2',text:'也尝一下面条'}];
  const activity=recentGroupActivity(state,now);
  assert.equal(activity.length,1);
  assert.equal(activity[0].text,action.parameters.content);
  assert.equal(activity[0].delivery,'已确认发送');
  assert.deepEqual(activity[0].heard.map(line=>line.text),['我喜欢面条','有空来吃']);
  assert.deepEqual(new Set(activity[0].sourceIds),new Set(['q','u','a','q2','u2','a2','r-event']));
  const ledger=conversationEvidence(state);
  assert.equal(ledger.evidence(ledger.byId.get('a')).receipt.eventId,'r-event');
  assert.equal(ledger.evidence(ledger.byId.get('a2')).receipt.eventId,'r-event');
  state.receipts=[];
  assert.deepEqual(recentGroupActivity(state,now),[]);
  assert.equal(conversationEvidence(state).evidence(ledger.byId.get('a')),undefined);
  state.invalidSources.q='deleted';
  assert.deepEqual(recentGroupActivity(state,now),[]);
});

test('a receipt for a conflicting scene cannot replace the correctly attributed send',()=>{
  const {state,now}=fixture();
  state.actions.push({...state.actions[0],id:'other',receiptId:'other-r',parameters:{scene:'c2c',content:'本鱼爱白饭'}});
  state.receipts.push({receiptId:'other-r',actionId:'other',status:'COMPLETED',details:{kind:'qq.send',messageId:'another'}});
  state.events.push({...state.events.at(-1),eventId:'other-event',causationId:'other-r',payload:{actionId:'other'}});
  assert.ok(recentGroupActivity(state,now)[0].sourceIds.includes('r-event'));
  state.events[0].payload.groupId='other-group';
  assert.deepEqual(recentGroupActivity(state,now),[]);
});

test('deleted sources, silent turns, and expired experience are excluded',()=>{
  const {state,now}=fixture();state.invalidSources.q='deleted';assert.deepEqual(recentGroupActivity(state,now),[]);
  delete state.invalidSources.q;state.events[2].payload.silent=true;assert.deepEqual(recentGroupActivity(state,now),[]);
  delete state.events[2].payload.silent;assert.deepEqual(recentGroupActivity(state,now+86400001),[]);
});
