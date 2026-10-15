function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Graticule labels (stereographic)</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Graticule labels (stereographic)`
)}

function _map(DOM,html,width,height,path,outline,graticule,land,d3,svg,offset,projection,longitude,formatLatitude)
{
  const clipIn = DOM.uid();
  const clipOut = DOM.uid();
  return html`<svg width=${width} height=${height} viewBox="0 0 ${width} ${height}" style="display:block;">
  <defs>
    <clipPath id="${clipIn.id}"><path d="${path(outline)}"></path></clipPath>
    <clipPath id="${clipOut.id}"><path d="M0,0V${height}H${width}V0Z${path(outline)}"></path></clipPath>
  </defs>
  <path d="${path(graticule)}" stroke="#ccc" fill="none"></path>
  <path clip-path="${clipIn}" d="${path(land)}"></path>
  <path fill-opacity="0.1" clip-path="${clipOut}" d="${path(land)}"></path>
  <path d="${path(outline)}" stroke="#000" fill="none"></path>
  <g font-size="10" font-family="sans-serif" text-anchor="middle">
    ${d3.range(-80, 80 + 1, 10).map(y => svg`
    <text transform="translate(${offset(projection([longitude + 90, y]), 10) + ""})" dy="0.35em" x="6">${formatLatitude(y)}</text>
    <text transform="translate(${offset(projection([longitude - 90, y]), 10) + ""})" dy="0.35em" x="-6">${formatLatitude(y)}</text>`)}
  </g>
</svg>`;
}


function _formatLatitude(){return(
y => `${Math.abs(y)}°${y < 0 ? "S" : "N"}`
)}

function _formatLongitude(){return(
x => `${Math.abs(x)}°${x < 0 ? "W" : "E"}`
)}

function _path(d3,projection){return(
d3.geoPath(projection)
)}

function _longitude(){return(
-100
)}

function _projection(d3,longitude){return(
d3.geoStereographic().rotate([-longitude, 0])
)}

function _offset(projection){return(
([x, y], k) => {
  const [cx, cy] = projection.translate();
  const dx = x - cx, dy = y - cy;
  k /= Math.hypot(dx, dy);
  return [x + dx * k, y + dy * k];
}
)}

function _marginTop(){return(
30
)}

function _marginRight(){return(
40
)}

function _marginBottom(){return(
30
)}

function _marginLeft(){return(
40
)}

function _height(d3,projection,width,outline,marginLeft,marginRight,marginBottom,marginTop)
{
  const [[x0, y0], [x1, y1]] = d3.geoPath(projection.fitWidth(width, outline)).bounds(outline);
  const dx = x1 - x0;
  const k = (dx - marginLeft - marginRight) / dx;
  const dy = (y1 - y0) * k + marginBottom + marginTop;
  projection.scale(projection.scale() * k);
  projection.translate([(dx + marginLeft - marginRight) / 2, (dy + marginTop - marginBottom) / 2]);
  projection.precision(0.2);
  return Math.round(dy);
}


function _outline(d3,longitude){return(
d3.geoCircle().radius(90).center([longitude, 0])()
)}

function _graticule(d3){return(
d3.geoGraticule10()
)}

function _land(topojson,world){return(
topojson.feature(world, world.objects.land)
)}

function _world(FileAttachment){return(
FileAttachment("land-50m.json").json()
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["land-50m.json", {url: "https://static.observableusercontent.com/files/efcaaf9f0b260e09b6afeaee6dbc1b91ad45f3328561cd67eb16a1754096c1095f70d284acdc4b004910e89265b60eba2706334e0dc84ded38fd9209083d4cef", mimeType: "application/json"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("map")).define("map", ["DOM","html","width","height","path","outline","graticule","land","d3","svg","offset","projection","longitude","formatLatitude"], _map);
  main.variable(observer("formatLatitude")).define("formatLatitude", _formatLatitude);
  main.variable(observer("formatLongitude")).define("formatLongitude", _formatLongitude);
  main.variable(observer("path")).define("path", ["d3","projection"], _path);
  main.variable(observer("longitude")).define("longitude", _longitude);
  main.variable(observer("projection")).define("projection", ["d3","longitude"], _projection);
  main.variable(observer("offset")).define("offset", ["projection"], _offset);
  main.variable(observer("marginTop")).define("marginTop", _marginTop);
  main.variable(observer("marginRight")).define("marginRight", _marginRight);
  main.variable(observer("marginBottom")).define("marginBottom", _marginBottom);
  main.variable(observer("marginLeft")).define("marginLeft", _marginLeft);
  main.variable(observer("height")).define("height", ["d3","projection","width","outline","marginLeft","marginRight","marginBottom","marginTop"], _height);
  main.variable(observer("outline")).define("outline", ["d3","longitude"], _outline);
  main.variable(observer("graticule")).define("graticule", ["d3"], _graticule);
  main.variable(observer("land")).define("land", ["topojson","world"], _land);
  main.variable(observer("world")).define("world", ["FileAttachment"], _world);
  return main;
}
