// Exploratory routing controls only. These never count as feature acceptance.
export async function diagnoseFeatureInput({app,page}){
 const result={scope:'Controls added after acceptance failed; no feature acceptance inferred.'};
 result.window=await app.evaluate(({BrowserWindow})=>{const window=BrowserWindow.getAllWindows()[0];return {visible:window.isVisible(),focused:window.isFocused(),bounds:window.getBounds(),zoom:window.webContents.getZoomFactor()};});
 result.main=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scale:visualViewport.scale,zoom:getComputedStyle(document.documentElement).zoom,active:document.activeElement?.tagName}));
 const feature=page.frameLocator('iframe.feature-frame').first();
 const box=await feature.locator('#text').boundingBox();result.inputBox=box;
 result.hit=await page.evaluate(({x,y})=>{const node=document.elementFromPoint(x,y);return {tag:node?.tagName,src:node?.getAttribute('src'),css:node?{pointer:getComputedStyle(node).pointerEvents,zoom:getComputedStyle(node).zoom}:null};},{x:box.x+box.width/2,y:box.y+box.height/2});
 result.feature=await feature.locator('body').evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,zoom:getComputedStyle(document.documentElement).zoom,box:document.querySelector('#text').getBoundingClientRect().toJSON(),active:document.activeElement?.id}));
 await page.evaluate(()=>{
  const panel=document.createElement('section');panel.id='qa-routing-controls';panel.style='position:fixed;left:8px;top:8px;width:200px;height:200px;z-index:2147483647;background:#fff;color:#000';
  const button=document.createElement('button');button.textContent='Top input control';button.id='qa-top-input';button.onclick=event=>{window.qaTopEvent={trusted:event.isTrusted};};panel.append(button);
  const frame=document.createElement('iframe');frame.id='qa-srcdoc-control';frame.setAttribute('sandbox','allow-scripts');frame.style='width:190px;height:130px';frame.srcdoc='<label>Control text<input id="text"></label><button id="save">Save control</button>';panel.append(frame);document.body.append(panel);
 });
 await page.getByRole('button',{name:'Top input control',exact:true}).click();
 result.top=await page.evaluate(()=>window.qaTopEvent);
 const control=page.frameLocator('#qa-srcdoc-control');
 // Parent CSP correctly blocks inline srcdoc scripts. Install the diagnostic
 // observer through automation instead; do not relax production CSP.
 await control.locator('body').evaluate(()=>{window.qaEvents=[];for(const type of ['pointerdown','click','keydown','input'])document.addEventListener(type,event=>qaEvents.push({type,id:event.target.id,trusted:event.isTrusted}),true);});
 await control.getByRole('textbox',{name:'Control text',exact:true}).click();await page.keyboard.type('srcdoc control');
 await control.getByRole('button',{name:'Save control',exact:true}).click();
 result.srcdoc=await control.locator('body').evaluate(()=>({events:window.qaEvents,active:document.activeElement?.id,value:document.querySelector('#text').value}));
 await page.locator('#qa-routing-controls').evaluate(node=>node.remove());
 // Focus-only probe is deliberately NOT a pointer acceptance alternative.
 await feature.locator('#text').focus();await page.keyboard.type('focus probe');
 result.focusProbe=await feature.locator('body').evaluate(()=>({events:window.qaInput.events,value:document.querySelector('#text').value,active:document.activeElement?.id}));
 return result;
}
