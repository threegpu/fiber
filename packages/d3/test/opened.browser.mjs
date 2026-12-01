// Export apps/example first. This proof serves that export on an OS-assigned port.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { startDistServer } from "./dist-server.mjs";
import { captureTwin } from "./twin-viewport.mjs";

const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Chrome is required; set CHROME_PATH");
const server = await startDistServer();
const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--enable-unsafe-webgpu"] });
const artifacts = "/private/tmp/d3-opened";
mkdirSync(artifacts, { recursive: true });
try {
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console",(message)=>{if(message.type()==="error"){errors.push(message.text());console.error(message.text());}});
  await page.evaluateOnNewDocument(()=>{
    globalThis.__matrixBuffers=[];
    const create=GPUDevice.prototype.createBuffer;
    GPUDevice.prototype.createBuffer=function(descriptor){
      if(descriptor.usage&GPUBufferUsage.VERTEX)globalThis.__matrixBuffers.push({size:descriptor.size,limit:this.limits.maxUniformBufferBindingSize});
      return create.call(this,descriptor);
    };
  });

  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  const { png } = await captureTwin(page, { fixture: "opened-projection", target: "gpu", url: server.url, width: 400, height: 300 });
  writeFileSync(`${artifacts}/opened.png`, png);
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const markers = [
    { mark: "rect", shade: 64, point: [68, 98, 40], xRange: [0, 130] },
    { mark: "path", shade: 128, point: [188, 138, 0], xRange: [130, 260] },
    // Roboto I: centre of its symmetric ink, from the pinned 64px atlas metrics:
    // xoffset=2, width=14, base=67.0625, yoffset=18.0625, height=54.
    { mark: "text", shade: 176, point: [314.5, 169, 0], xRange: [260, 400] },
  ];
  const rows = markers.map(({ mark, shade, point: [x, y, z], xRange }) => {
    let sumX = 0, sumY = 0, pixels = 0;
    for (let py = 0; py < 300; py++) for (let px = xRange[0]; px < xRange[1]; px++) {
      const offset = (py * 400 + px) * info.channels;
      if ([0, 1, 2].every((channel) => Math.abs(data[offset + channel] - shade) <= 2)) {
        sumX += px + 0.5; sumY += py + 0.5; pixels++;
      }
    }
    assert.ok(pixels >= 5, `${mark}: no measurable ink (${pixels} pixels)`);
    const angle = Math.PI / 6, c = Math.cos(angle), s = Math.sin(angle);
    const X = x - 200, Y = -c * (y - 150) + s * z, Z = s * (y - 150) + c * z;
    const d = 300 / (2 * Math.tan(50 * Math.PI / 360)), w = 1 - Z / d;
    const expected = [200 + X / w, 150 - Y / w], actual = [sumX / pixels, sumY / pixels];
    const error = actual.map((value, i) => Math.abs(value - expected[i]));
    assert.ok(error.every((value) => value <= 1), `${mark}: centroid ${actual} differs from formula ${expected} by ${error}`);
    return { mark, pixels, actual, expected, error };
  });
  const rolled = await captureTwin(page, { fixture: "rolled-at-rest", target: "gpu", url: server.url, width: 400, height: 300 });
  writeFileSync(`${artifacts}/rolled-at-rest.png`, rolled.png);
  const rolledPixels = await sharp(rolled.png).removeAlpha().raw().toBuffer();
  const rolledInk = [];
  for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
    const offset = (y * 400 + x) * 3;
    if ([0, 1, 2].every((c) => rolledPixels[offset + c] === 64)) rolledInk.push([x, y]);
  }
  assert.ok(rolledInk.length > 100, "rolled rect must have measurable ink");
  // A clockwise 90-degree roll takes the original top-left (240,100) to (250,190).
  const rolledCorner = [Math.max(...rolledInk.map(([x]) => x)) + 1, Math.min(...rolledInk.map(([, y]) => y))];
  assert.ok(rolledCorner.every((value, i) => Math.abs(value - [250, 190][i]) <= 1), `rolled corner ${rolledCorner}, expected 250,190`);
  const oldCorner = (101 * 400 + 241) * 3;
  assert.deepEqual(Array.from(rolledPixels.subarray(oldCorner, oldCorner + 3)), [255, 255, 255], "pre-roll corner must be background");
  const roll = { rolledCorner, expected: [250, 190], pixels: rolledInk.length };
  console.log(JSON.stringify(roll));

  const boxes = await captureTwin(page, {fixture:"opened-boxes",target:"gpu",url:server.url,width:400,height:300});
  writeFileSync(`${artifacts}/boxes.png`,boxes.png);
  const boxPixels = await sharp(boxes.png).removeAlpha().raw().toBuffer();
  const project = ([x,y,z]) => {
    const cx=Math.cos(Math.PI/6),sx=Math.sin(Math.PI/6),cy=Math.cos(25*Math.PI/180),sy=Math.sin(25*Math.PI/180);
    const X=cy*(x-200)+sy*z, rz=-sy*(x-200)+cy*z;
    const Y=-cx*(y-150)+sx*rz,Z=sx*(y-150)+cx*rz;
    const w=1-Z/(300/(2*Math.tan(50*Math.PI/360)));
    return [200+X/w,150-Y/w];
  };
  const inside = (point, vertices) => {
    const crosses=vertices.map((a,i)=>{const b=vertices[(i+1)%vertices.length];return (b[0]-a[0])*(point[1]-a[1])-(b[1]-a[1])*(point[0]-a[0]);});
    return crosses.every((n)=>n>0)||crosses.every((n)=>n<0);
  };
  for (const [x,y,w,h,z] of [[100,90,90,80,75],[125,110,110,85,10]]) {
    const face=[[x,y,z],[x+w,y,z],[x+w,y+h,z],[x,y+h,z]].map(project);
    assert.ok(inside([175.5,107.5],face),"overlap probe must lie inside both projected front faces");
  }
  const probes = [
    {name:"near front", point:project([145,130,75]), shade:128},
    {name:"far front", point:project([200,180,10]), shade:192},
    {name:"shaded side", point:project([100,130,52.5]), shade:96, tolerance:1},
    {name:"near wins although first", point:[175,107], shade:128},
    {name:"zero-depth translucent front once", point:project([320,225,0]), shade:192, tolerance:1},
  ].map(({name,point,shade,tolerance=0})=>{
    const [x,y]=point.map(Math.floor),offset=(y*400+x)*3,actual=Array.from(boxPixels.subarray(offset,offset+3));
    assert.ok(actual.every((value)=>Math.abs(value-shade)<=tolerance),`${name} at ${x},${y}: ${actual}, expected ${shade}`);
    return {name,point:[x,y],actual,expected:shade};
  });
  const order = await captureTwin(page, { fixture: "opened-translucent-order", target: "gpu", url: server.url, width: 400, height: 300 });
  writeFileSync(`${artifacts}/opened-translucent-order.png`, order.png);
  const orderPixels = await sharp(order.png).removeAlpha().raw().toBuffer();
  const opaque = 128, translucent = 255, opacity = 0.5;
  const blended = Math.round(translucent * opacity + opaque * (1 - opacity));
  const scenes = [
    { name: "path splits runs: later far opaque wins", cx: 65, shade: opaque },
    { name: "one run: near translucent blends over far opaque", cx: 195, shade: blended },
    { name: "one run: near opaque hides far translucent", cx: 325, shade: opaque },
  ];
  const faces = scenes.map(({ cx }) => [0, 20].map((z) => [[cx - 35, 115, z], [cx + 35, 115, z], [cx + 35, 175, z], [cx - 35, 175, z]].map(project)));
  const ranges = faces.map((pair) => { const xs = pair.flat().map(([x]) => x); return [Math.min(...xs), Math.max(...xs)]; });
  for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i - 1][1] < ranges[i][0], "paint-order scenes must not overlap on screen");
  const orderProbes = scenes.map(({ name, cx, shade }, i) => {
    const point = project([cx, 145, 0]).map(Math.floor), centre = point.map((v) => v + 0.5);
    assert.ok(point[0] >= 0 && point[0] < 400 && point[1] >= 0 && point[1] < 300, `${name}: probe is outside the viewport`);
    assert.ok(faces[i].every((face) => inside(centre, face)), `${name}: overlap probe must be inside both projected rects`);
    const offset = (point[1] * 400 + point[0]) * 3, actual = Array.from(orderPixels.subarray(offset, offset + 3));
    return { name, point, actual, expected: shade, passed: actual.length === 3 && actual.every((v) => Math.abs(v - shade) <= 1) };
  });
  // Record all three outcomes before failing, so the depth-test mutant proves the two controls stay green.
  writeFileSync(`${artifacts}/opened-translucent-order.json`, JSON.stringify(orderProbes, null, 2));
  console.log(JSON.stringify({ orderProbes }, null, 2));
  assert.ok(orderProbes.every((probe) => probe.passed), `opened paint order: ${JSON.stringify(orderProbes)}`);

  const lines = await captureTwin(page,{fixture:"opened-lines",target:"gpu",url:server.url,width:400,height:300});
  writeFileSync(`${artifacts}/lines.png`,lines.png);
  const openPoint=([x,y,z])=>{
    const cx=Math.cos(Math.PI/6),sx=Math.sin(Math.PI/6),cy=Math.cos(20*Math.PI/180),sy=Math.sin(20*Math.PI/180);
    const X=cy*(x-200)+sy*z,rotatedZ=-sy*(x-200)+cy*z,Y=-cx*(y-150)+sx*rotatedZ,Z=sx*(y-150)+cx*rotatedZ;
    const w=1-Z/(300/(2*Math.tan(50*Math.PI/360)));
    return {point:[200+X/w,150-Y/w],w};
  };
  const ink=async(png,shade,minimum=20)=>{
    const pixels=await sharp(png).removeAlpha().raw().toBuffer();const points=[];
    for(let y=0;y<300;y++)for(let x=0;x<400;x++){const i=(y*400+x)*3;if([0,1,2].every((c)=>Math.abs(pixels[i+c]-shade)<=2))points.push([x+0.5,y+0.5]);}
    assert.ok(points.length>minimum,`no real ink for marker ${shade}`);return points;
  };
  const lineMetrics=async(png,endZ)=>{
    const points=await ink(png,64),start=openPoint([60,60,0]).point,end=openPoint([300,200,endZ]).point;
    const length=Math.hypot(end[0]-start[0],end[1]-start[1]),direction=[(end[0]-start[0])/length,(end[1]-start[1])/length];
    const distances=points.map(([x,y])=>(x-start[0])*direction[0]+(y-start[1])*direction[1]);
    const errors=[Math.abs(Math.min(...distances)),Math.abs(Math.max(...distances)-length)];
    assert.ok(errors.every((e)=>e<=2),`line endpoint error ${errors}`);return errors;
  };
  const lineError=await lineMetrics(lines.png,80);
  const circleMetrics=async(png,position)=>{
    const points=await ink(png,128),n=points.length,centroid=[points.reduce((s,p)=>s+p[0],0)/n,points.reduce((s,p)=>s+p[1],0)/n];
    let xx=0,yy=0,xy=0;for(const [x,y] of points){xx+=(x-centroid[0])**2;yy+=(y-centroid[1])**2;xy+=(x-centroid[0])*(y-centroid[1]);}
    const target=openPoint(position),error=centroid.map((v,i)=>Math.abs(v-target.point[i])),imbalance=Math.abs(xx-yy)/(xx+yy),cross=Math.abs(xy)/(xx+yy),radius=Math.sqrt(2*(xx+yy)/n),expectedRadius=20/target.w;
    assert.ok(error.every((e)=>e<=1),`circle centroid ${centroid} differs from ${target.point}`);
    assert.ok(imbalance<0.03&&cross<0.03,`circle is tilted: moments ${imbalance}, ${cross}`);
    assert.ok(Math.abs(radius-expectedRadius)<=1,`circle radius ${radius} differs from ${expectedRadius}`);
    return {centroid,expected:target.point,error,imbalance,cross,radius,expectedRadius};
  };
  const circle=await circleMetrics(lines.png,[280,80,60]);
  // A later document edit must reach the same shared matrix buffer on the GPU.
  await page.evaluate(async()=>{
    const circle=globalThis.__d3FacingCircle;if(!circle)throw new Error("circle probe missing");
    circle.setAttribute("cx",260);circle.setAttribute("cy",100);circle.setAttribute("z",80);
    await new Promise((resolve)=>{let n=0;const tick=()=>++n===4?resolve():requestAnimationFrame(tick);requestAnimationFrame(tick);});
  });
  const editedPng=await (await page.$("#d3-twin-capture")).screenshot({type:"png"});
  writeFileSync(`${artifacts}/lines-edited.png`,editedPng);
  const editedCircle=await circleMetrics(editedPng,[260,100,80]);
  // Changing line data rebuilds the run; the facing buffer must survive that lifecycle too.
  await page.evaluate(async()=>{
    const line=globalThis.__d3FacingCircle.parentNode.children.find((node)=>node.tagName==="line");if(!line)throw new Error("line probe missing");line.setAttribute("z2",100);
    await new Promise((resolve)=>{let n=0;const tick=()=>++n===4?resolve():requestAnimationFrame(tick);requestAnimationFrame(tick);});
  });
  const rebuiltPng=await (await page.$("#d3-twin-capture")).screenshot({type:"png"});
  const rebuiltCircle=await circleMetrics(rebuiltPng,[260,100,80]),rebuiltLineError=await lineMetrics(rebuiltPng,100);

  // Prime all consumers, then keep each hidden across two separate rendered edits.
  await captureTwin(page,{fixture:"matrix-consumers",target:"gpu",url:server.url,width:400,height:300});
  const step=async({open,tag,index,x,y}={})=>{
    await page.evaluate(async({open,tag,index,x,y})=>{
      const root=globalThis.__d3MatrixConsumers;if(!root)throw new Error("matrix fixture missing");
      if(open!==undefined)root.__camera={rx:open?30:0,ry:open?20:0,rz:0,fov:50};
      if(tag){const mark=root.children.find((node)=>node.getAttribute("id")===`${tag}-${index}`);if(!mark)throw new Error("matrix mark missing");mark.setAttribute(tag==="circle"?"cx":"x",x);mark.setAttribute(tag==="circle"?"cy":"y",y);}
      await new Promise((resolve)=>{let n=0;const tick=()=>++n===4?resolve():requestAnimationFrame(tick);requestAnimationFrame(tick);});
    },{open,tag,index,x,y});
  };
  const hiddenMatrices=[],stale=[];
  const checkHidden=async(sequence,open,circles,rects=[])=>{
    const png=await(await page.$("#d3-twin-capture")).screenshot({type:"png"});writeFileSync(`${artifacts}/matrices-${sequence}.png`,png);
    const pixels=await sharp(png).removeAlpha().raw().toBuffer();
    const probe=(name,point,shade)=>{const [x,y]=point.map(Math.floor);assert.ok(x>=0&&x<400&&y>=0&&y<300,`${name} outside viewport`);const actual=Array.from(pixels.subarray((y*400+x)*3,(y*400+x)*3+3));const row={sequence,name,point:[x,y],actual,expected:shade};hiddenMatrices.push(row);if(!actual.every((v)=>Math.abs(v-shade)<=2))stale.push(row);};
    circles.forEach(([x,y],i)=>probe(`circle ${i}`,open?openPoint([x,y,20]).point:[x,y],i===0?64:128));
    rects.forEach(([x,y],i)=>{probe(`rect ${i} front`,openPoint([x+12,y+12,40]).point,i===0?64:128);probe(`rect ${i} side`,openPoint([x+12,y+24,25]).point,i===0?48:96);});
  };
  await step({open:true});await checkHidden("prime",true,[[70,70],[150,70]],[[70,180],[150,180]]);assert.deepEqual(stale,[],"matrix consumers must draw correctly before edits");
  await step({tag:"circle",index:0,x:90,y:90});await step({tag:"circle",index:1,x:180,y:90});await step({open:false});
  await checkHidden("a-rest",false,[[90,90],[180,90]]);
  await step({tag:"circle",index:0,x:110,y:110});await step({tag:"circle",index:1,x:210,y:110});await step({open:true});
  await checkHidden("b-facing",true,[[110,110],[210,110]]);
  await step({open:false});await step({tag:"rect",index:0,x:90,y:190});await step({tag:"rect",index:1,x:180,y:190});await step({open:true});
  await checkHidden("c-boxes",true,[[110,110],[210,110]],[[90,190],[180,190]]);
  const matrixBuffers=await page.evaluate(()=>globalThis.__matrixBuffers.filter(({size})=>size===1102*64));
  assert.ok(matrixBuffers.length>=5&&matrixBuffers.every(({size,limit})=>size>limit),`expected circle rest/facing and rect rest/front/sides vertex buffers above the device uniform limit: ${JSON.stringify(matrixBuffers)}`);
  console.log(JSON.stringify({matrixBuffers,hiddenMatrices,stale},null,2));
  writeFileSync(`${artifacts}/hidden-matrices.json`,JSON.stringify({matrixBuffers,hiddenMatrices,stale},null,2));
  assert.deepEqual(stale,[],"hidden matrix consumers lost edits");

  const axisRest=await captureTwin(page,{fixture:"depth-axis-at-rest",target:"gpu",url:server.url,width:400,height:300});
  writeFileSync(`${artifacts}/depth-axis-rest.png`,axisRest.png);
  const restPixels=await sharp(axisRest.png).removeAlpha().raw().toBuffer();let axisInk=0,referenceInk=0;
  for(let i=0;i<restPixels.length;i+=3){if([64,80,96,128,160].some((shade)=>[0,1,2].every((c)=>Math.abs(restPixels[i+c]-shade)<=2)))axisInk++;if([0,1,2].every((c)=>restPixels[i+c]===192))referenceInk++;}
  assert.equal(axisInk,0,"depth axis must paint zero pixels at rest");assert.ok(referenceInk>100,"reference rect must render at rest");
  const axisOpened=await captureTwin(page,{fixture:"opened-depth-axis",target:"gpu",url:server.url,width:400,height:300});
  writeFileSync(`${artifacts}/depth-axis-opened.png`,axisOpened.png);
  const projectDepth=([x,y,z])=>{const c=Math.cos(Math.PI/6),s=Math.sin(Math.PI/6),X=c*(x-200)+s*z,Z=-s*(x-200)+c*z,w=1-Z/(300/(2*Math.tan(50*Math.PI/360)));return [200+X/w,150+(y-150)/w];};
  const depthTicks=[];
  for(const [index,value] of [0,50,100].entries()){
    const points=await ink(axisOpened.png,[64,80,96][index],2),a=projectDepth([100,140,value*2]),b=projectDepth([100,146,value*2]);
    const length=Math.hypot(b[0]-a[0],b[1]-a[1]),direction=[(b[0]-a[0])/length,(b[1]-a[1])/length];
    const distances=points.map(([x,y])=>{const t=(x-a[0])*direction[0]+(y-a[1])*direction[1],clamped=Math.max(0,Math.min(length,t));return {t,error:Math.hypot(x-a[0]-clamped*direction[0],y-a[1]-clamped*direction[1])};});
    const error=Math.max(...distances.map((p)=>p.error)),ends=[Math.abs(Math.min(...distances.map((p)=>p.t))),Math.abs(Math.max(...distances.map((p)=>p.t))-length)];
    assert.ok(error<=2&&ends.every((e)=>e<=2),`depth tick ${value}: point error ${error}, ends ${ends}`);depthTicks.push({value,pixels:points.length,a,b,error,ends});
  }
  writeFileSync(`${artifacts}/depth-axis.json`,JSON.stringify({axisInk,referenceInk,depthTicks},null,2));console.log(JSON.stringify({axisInk,referenceInk,depthTicks},null,2));
  assert.deepEqual(errors, []);
  writeFileSync(`${artifacts}/report.json`, JSON.stringify({ roll, orderProbes, rows, probes, lineError, circle, editedCircle, rebuiltCircle, rebuiltLineError, errors }, null, 2));
  console.log(JSON.stringify({ roll, orderProbes, rows, probes, lineError, circle, editedCircle, rebuiltCircle, rebuiltLineError, errors }, null, 2));
} finally {
  await browser.close(); await server.close();
}
