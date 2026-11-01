// Compare the actual mark with its floor rings hidden/shown at the same frozen
// geometry/light pose. Outside pixels prove that removing the rings cannot pass.
import assert from "node:assert/strict";
import { setSiteViewport } from "./site-browser.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { serve } from "./web-smoke.mjs";
import { rewriteSceneModule, instrumentScene } from "./site-scene-test.mjs";

const artifacts = resolve(process.argv[3]);
mkdirSync(artifacts, { recursive:true });
const server = await serve(resolve(process.argv[2]));
const browser = await puppeteer.connect({ browserURL:process.env.SITE_CHROME_URL ?? "http://localhost:9222", defaultViewport:null });
const page = await browser.newPage();
await page.emulateFocusedPage(true);
const result = { rows:[], errors:[] };
const pause = ms => new Promise(r=>setTimeout(r,ms));
const instrumentation = await rewriteSceneModule(page, source=>instrumentScene(source,{holdMarkTime:true}));
page.on("pageerror",error=>result.errors.push(error.message));
page.on("console",message=>{if(message.type()==="error")result.errors.push(message.text())});
await page.evaluateOnNewDocument(()=>{
  window.__scenes=[];
  window.__THREE_DEVTOOLS__=new EventTarget();
  window.__THREE_DEVTOOLS__.addEventListener("observe",event=>{if(event.detail?.isScene)window.__scenes.push(event.detail)});
});
try {
  for (const [width,height] of [[1440,Number(process.env.SITE_VIEWPORT_HEIGHT ?? 1050)],[390,844]]) {
    await setSiteViewport(page, {width,height,deviceScaleFactor:1});
    await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:"load"});
    await page.bringToFront();
    await page.waitForSelector('.tg-stage[data-status="live"]',{timeout:40000});
    await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector(".tg-poster")).opacity)===0,{polling:50});
    await page.addStyleTag({content:'html,body{background:#000!important} *{visibility:hidden!important} .tg-stage,.tg-stage-canvas,.tg-stage-canvas *{visibility:visible!important} .tg-stage::before,.tg-stage::after{display:none!important}'});
    await page.evaluate(()=>{
      const scene=window.__scenes.find(s=>s.getObjectByName("ImpossibleMark"));
      if(!scene)throw new Error("Real mark scene missing");
      window.__ringScene=scene;
      window.__rings=[];
      scene.traverse(node=>{if(node.isMesh&&node.geometry.type==="TorusGeometry")window.__rings.push(node)});
      if(window.__rings.length!==3)throw new Error("All three real floor rings required");
      const before=scene.onBeforeRender;
      scene.onBeforeRender=function(...args){
        before.apply(this,args);
        if(window.__ringFreeze){
          for(const pose of window.__ringFreeze){pose.node.position.copy(pose.position);pose.node.quaternion.copy(pose.quaternion);pose.node.scale.copy(pose.scale)}
          scene.updateMatrixWorld(true);
        }
      };
    });
    const stage=await (await page.$(".tg-stage")).boundingBox();
    const box=await (await page.$(".tg-stage-canvas canvas")).boundingBox();
    const clip={x:Math.max(0,Math.floor(box.x)),y:Math.max(0,Math.floor(box.y))};
    clip.width=Math.min(width,Math.ceil(box.x+box.width))-clip.x;
    clip.height=Math.min(height,Math.ceil(box.y+box.height))-clip.y;
    for (const [name,dx,dy] of [["rest",0,0],["left",-1,0],["right",1,0],["up",0,-1],["down",0,1],["up-left",-1,-1],["up-right",1,-1],["down-left",-1,1],["down-right",1,1]]) {
      if(dx||dy){
        const x=stage.x+stage.width*0.4,y=stage.y+stage.height*0.7;
        await page.mouse.move(x,y);await page.mouse.down();
        await page.mouse.move(x+dx*stage.height,y+dy*stage.height,{steps:12});
        await pause(600);
      } else {await page.mouse.move(width-5,10);await pause(900)}
      const geometry=await page.evaluate(()=>{
        const scene=window.__ringScene,mark=scene.getObjectByName("ImpossibleMark");
        const frozen=[];
        const snapshot=node=>frozen.push({node,position:node.position.clone(),quaternion:node.quaternion.clone(),scale:node.scale.clone()});
        mark.traverse(snapshot);scene.traverse(node=>{if(node.isLight)snapshot(node)});
        window.__ringFreeze=frozen;
        scene.updateMatrixWorld(true);
        let markMin=Infinity,ringMax=-Infinity,vertices=0;
        const point=mark.position.clone();
        mark.traverse(node=>{if(!node.isMesh)return;const positions=node.geometry.attributes.position;for(let i=0;i<positions.count;i++){point.fromBufferAttribute(positions,i).applyMatrix4(node.matrixWorld);markMin=Math.min(markMin,point.z);vertices++}});
        for(const ring of window.__rings){const positions=ring.geometry.attributes.position;for(let i=0;i<positions.count;i++){point.fromBufferAttribute(positions,i).applyMatrix4(ring.matrixWorld);ringMax=Math.max(ringMax,point.z)}}
        return {markMin,ringMax,vertices,pitch:mark.rotation.x,yaw:mark.rotation.y};
      });
      assert(geometry.vertices>100,"Actual mark geometry required");
      if(dx)assert(Math.abs(geometry.yaw)>0.98,"Drag must reach real yaw clamp");
      if(dy)assert(Math.abs(geometry.pitch)>0.98,"Drag must reach real pitch clamp");
      async function capture(visible){
        await page.evaluate(visible=>window.__rings.forEach(ring=>{ring.visible=visible}),visible);
        await pause(150);
        const bytes=await page.screenshot({clip,captureBeyondViewport:false});
        writeFileSync(join(artifacts,`${width}-${name}-${visible?"rings":"no-rings"}.png`),bytes);
        return sharp(bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
      }
      const hidden=await capture(false),shown=await capture(true);
      const {data,info}=hidden;
      const mask=new Uint8Array(info.width*info.height);
      for(let i=0;i<mask.length;i++){
        const k=i*info.channels,hi=Math.max(data[k],data[k+1],data[k+2]),lo=Math.min(data[k],data[k+1],data[k+2]);
        mask[i]=Number(hi>110&&hi-lo>50);
      }
      let interior=0,changedInterior=0,outside=0,maxInteriorDifference=0;
      for(let y=3;y<info.height-3;y++)for(let x=3;x<info.width-3;x++){
        const i=y*info.width+x,k=i*info.channels;
        const delta=Math.max(...[0,1,2].map(channel=>Math.abs(data[k+channel]-shown.data[k+channel])));
        let inside=mask[i]===1;
        if(inside)for(let yy=-3;yy<=3;yy++)for(let xx=-3;xx<=3;xx++)if(!mask[i+yy*info.width+xx])inside=false;
        if(inside){interior++;maxInteriorDifference=Math.max(maxInteriorDifference,delta);if(delta>3)changedInterior++}
        else if(!mask[i]&&delta>3)outside++;
      }
      const row={width,pose:name,...geometry,interior,changedInterior,maxInteriorDifference,outside};
      result.rows.push(row);console.log(JSON.stringify(row));
      assert(interior>500,"A substantial opaque mark interior must be judged");
      assert(outside>20,"The real rings must remain visible outside the mark");
      assert.equal(changedInterior,0,"Floor rings must not change opaque mark pixels");
      assert(geometry.ringMax<geometry.markMin,"Every ring vertex must stay behind every mark vertex");
      await page.evaluate(()=>{window.__ringFreeze=null});
      if(dx||dy){await page.mouse.up();await page.waitForFunction(()=>{const mark=window.__ringScene.getObjectByName("ImpossibleMark");return mark.rotation.x===0&&mark.rotation.y===0},{polling:50})}
    }
  }
  assert.deepEqual(result.errors,[]);assert.deepEqual(instrumentation.errors,[]);
  assert.equal(instrumentation.applied,2,"Both viewport loads must reach the real scene module");
  console.log("PASS: all floor rings stay behind the actual mark at rest and eight full-pry poses, at both viewports");
} finally {
  writeFileSync(join(artifacts,"result.json"),JSON.stringify({...result,instrumentation},null,2));
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  await page.close();browser.disconnect();
}
