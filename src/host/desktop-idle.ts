export const DESKTOP_IDLE_SECONDS=120;
export interface DesktopIdleSample {seconds:number;generation:number}

/** Volatile system input observation. Never records keystrokes, cursor positions or presence. */
export class DesktopIdle {
  private sample?: DesktopIdleSample & {observedAt:number};
  private generation=0;
  constructor(private readonly onSample?:()=>void) {}

  update(seconds:number, observedAt:number, now=Date.now()):void {
    if(!Number.isSafeInteger(seconds)||seconds<0||seconds>31536000||!Number.isFinite(observedAt)||observedAt>now||now-observedAt>30000)throw Error('空闲观察无效');
    if(this.sample && observedAt<=this.sample.observedAt)return;
    const elapsed=this.sample ? observedAt-this.sample.observedAt : 0;
    if(!this.sample || elapsed>30000 || seconds+2<this.sample.seconds+elapsed/1000)this.generation++;
    this.sample={seconds,observedAt,generation:this.generation};
    this.onSample?.();
  }
  clear():void {this.generation++;this.sample=undefined;}
  snapshot(now=Date.now()):DesktopIdleSample|undefined {
    if(!this.sample || now<this.sample.observedAt || now-this.sample.observedAt>30000)return undefined;
    return {seconds:this.sample.seconds,generation:this.sample.generation};
  }
  eligible(now=Date.now()):boolean {return (this.snapshot(now)?.seconds??0)>=DESKTOP_IDLE_SECONDS;}
}
