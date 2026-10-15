function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Vector field</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Vector field

This map shows the speed (size) and direction (orientation and color) of simulated wind. Based on a [Vega](https://vega.github.io/vega/examples/wind-vectors/) and [LitVis example](https://github.com/gicentre/litvis/blob/master/examples/windVectors.md).`
)}

function _map(d3,data,DOM,land)
{
  const projection = d3.geoEquirectangular();

  // Specify the dimensions.
  const width = 928;
  const margin = 10;

  // Compute the height
  const points = {type: "MultiPoint", coordinates: data.map(d => [d.longitude, d.latitude])};
  const [[x0, y0], [x1, y1]] = d3.geoPath(projection.fitWidth(width - margin * 2, points)).bounds(points);
  const [tx, ty] = projection.translate();
  const height = Math.ceil(y1 - y0) + margin * 2;
  projection.translate([tx + margin, ty + margin]);

  // Create the scales.
  const length = d3.scaleSqrt([0, d3.max(data, d => d.speed)], [0, 2]);
  const color = d3.scaleSequential([0, 360], d3.interpolateRainbow);

  const context = DOM.context2d(width, height);
  const path = d3.geoPath(projection, context);
  context.canvas.style.maxWidth = "100%";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "#eee";
  context.lineWidth = 1.5;
  context.lineJoin = "round";
  context.beginPath(), path(land), context.stroke();
  for (const {longitude, latitude, speed, dir} of data) {
    context.save();
    context.translate(...projection([longitude, latitude]));
    context.scale(length(speed), length(speed));
    context.rotate(dir * Math.PI / 180);
    context.beginPath();
    context.moveTo(-2, -2);
    context.lineTo(2, -2);
    context.lineTo(0, 8);
    context.closePath();
    context.fillStyle = color(dir);
    context.fill();
    context.restore();
  }
  return context.canvas;
}


function _data(FileAttachment){return(
FileAttachment("wind.csv").csv({typed: true})
)}

function _land(topojson,world){return(
topojson.feature(world, world.objects.land)
)}

function _world(d3){return(
d3.json("https://cdn.jsdelivr.net/npm/world-atlas@2/land-50m.json")
)}

function _6(md){return(
md`Or, using [Observable Plot](/plot/)’s concise API:`
)}

function _7(Plot,d3,data,land){return(
Plot.plot({
  width: 800,
  height: 604,
  projection: {
    type: "equirectangular",
    domain: {
      type: "MultiPoint",
      coordinates: [
        [d3.min(data, (d) => d.longitude) - .3, d3.min(data, (d) => d.latitude) - .3],
        [d3.max(data, (d) => d.longitude) + .3, d3.max(data, (d) => d.latitude) + .3]
      ]
    }
  },
  color: {scheme: "Rainbow", domain: [0, 360]},
  length: {type: "sqrt", range: [0, 12]},
  marks: [
    Plot.vector(data, {x: "longitude", y: "latitude", stroke: "dir", rotate: d => 180 + d.dir, length: "speed"}),
    Plot.geo(land, {stroke: "white"})
  ],
  style: "background: black;"
})
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["wind.csv", {url: "https://static.observableusercontent.com/files/6eefcec611a3198f982b88415965199ff3b5d591dd61cf3267b44cc473167afce645c6397b6f497040b64b859bb8d8c571136bda2c9535e57234f609728d5afc", mimeType: "text/csv"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("map")).define("map", ["d3","data","DOM","land"], _map);
  main.variable(observer("data")).define("data", ["FileAttachment"], _data);
  main.variable(observer("land")).define("land", ["topojson","world"], _land);
  main.variable(observer("world")).define("world", ["d3"], _world);
  main.variable(observer()).define(["md"], _6);
  main.variable(observer()).define(["Plot","d3","data","land"], _7);
  return main;
}
