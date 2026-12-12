// How the window asks for a chat. Requests and results of finished steps are loaded when a step
// is opened; Diagnostics view searches them, so it asks for everything.
const VIEW_KEY='exomina.interfaceView';
const diagnostics=()=>{try{return localStorage.getItem(VIEW_KEY)==='diagnostics';}catch{return false;}};
export const windowFlag=()=>diagnostics()?{}:{window:true};
export const chatRequest=id=>({id,...windowFlag()});
