/** Own only this feature's sleep blocker. Display sleep remains allowed. */
export class RndAwake {
  constructor({blocker,now=()=>Date.now()}){this.blocker=blocker;this.now=now;this.id=null;this.error=null;}
  sync(view={}){
    const needed=(view.programs||[]).some(program=>program.enabled&&Date.parse(program.overnight?.until)>this.now());
    try{
      if(needed&&(this.id===null||!this.blocker.isStarted(this.id)))this.id=this.blocker.start('prevent-app-suspension');
      if(!needed)this.close();
      this.error=null;
    }catch(error){this.error=String(error.message||error);}
    return this.view();
  }
  view(){try{return {active:this.id!==null&&this.blocker.isStarted(this.id),error:this.error};}catch(error){return {active:false,error:String(error.message||error)};}}
  close(){if(this.id!==null){if(this.blocker.isStarted(this.id))this.blocker.stop(this.id);this.id=null;}}
}
