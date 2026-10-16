function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Non-contiguous cartogram</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Non-contiguous cartogram

The colored area of each state represents the proportion of the state’s adult population self-reporting as obese (BMI ≥ 30). Data: [CDC](https://www.cdc.gov/obesity/data/prevalence-maps.html)`
)}

function _year(Inputs,Event)
{
  const input = Inputs.radio(new Map([["2008", 0], ["2018", 1]]), { value: 0 });
  const t = setTimeout(() => {
    input.value = 1;
    input.dispatchEvent(new Event("input"));
  }, 2000);
  input.addEventListener("input", () => clearTimeout(t));
  return input;
}


function _3(Legend,chart){return(
Legend(chart.scales.color, {title: "Adult obesity (self-reported)", tickFormat: "%"})
)}

function _chart(d3,data,topojson,us)
{

  // Specify the chart’s dimensions. In this case we use the bounding box of the projected
  // US-Atlas, see https://github.com/topojson/us-atlas
  const width = 975;
  const height = 610;

  // Create the color scale.
  const color = d3.scaleSequential(d3.extent(Array.from(data.values()).flat()), d3.interpolateReds).nice();

  // The path generator is used to draw the shapes and to compute their centroids.
  const path = d3.geoPath();

  // Create the SVG container.
  const svg = d3.create("svg")
      .attr("viewBox", [0, 0, width, height])
      .attr("width", width)
      .attr("height", height)
      .attr("stroke-linejoin", "round")
      .attr("stroke-linecap", "round")
      .attr("style", "max-width: 100%; height: auto;");

  svg.append("path")
      .datum(topojson.mesh(us, us.objects.states))
      .attr("fill", "none")
      .attr("stroke", "#ccc")
      .attr("d", path);

  
  function transform(d, year) {
    const [x, y] = path.centroid(d);
    return `
      translate(${x},${y})
      scale(${Math.sqrt(data.get(d.id)[year])})
      translate(${-x},${-y})
    `;
  }

  // Append a path for each state.
  const state = svg.append("g")
      .attr("stroke", "#000")
    .selectAll("path")
    .data(topojson.feature(us, us.objects.states).features.filter(d => data.has(d.id)))
    .join("path")
      .attr("vector-effect", "non-scaling-stroke")
      .attr("d", path)
      .attr("fill", d => color(data.get(d.id)[0]))
      .attr("transform", d => transform(d, 0));

  // Append tooltips.
  const format = d3.format(".1%");
  state.append("title")
      .text(d => `${d.properties.name}
${format(data.get(d.id)[0])} in 2008
${format(data.get(d.id)[1])} in 2018`);

  return Object.assign(svg.node(), {
    update(year) {
      state.transition()
          .duration(750)
          .attr("fill", d => color(data.get(d.id)[year]))
          .attr("transform", d => transform(d, year));
    },
    scales: {color}
  });
}


function _5(chart,year){return(
chart.update(year)
)}

async function _data(FileAttachment){return(
new Map((await FileAttachment("obesity-2008-2018.csv").csv()).map(({id, obesity2008, obesity2018}) => [id, [+obesity2008, +obesity2018]]))
)}

function _us(FileAttachment){return(
FileAttachment("states-albers-10m.json").json()
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  main.define("module 1", async () => runtime.module((await import("/@d3/color-legend.js?v=4&resolutions=9273aa0adbfd9ae3@503")).default));
  const fileAttachments = new Map([
    ["states-albers-10m.json", {url: "https://static.observableusercontent.com/files/75faaaca1f1a4f415145b9db520349a3a0b93a53c1071346a30e6824586a7c251f45367d9262ed148b7a2b5c2694aa7703f3ac88051abc65066fd0074fdf9c9e", mimeType: "application/json"}],
    ["obesity-2018.csv", {url: "https://static.observableusercontent.com/files/b0f9b36756cd1af09ff23b592efe7588e948d0121d83d9877f29cfa5ab85c3c3863fb1505419e7fec7bca57f6945c22ecbe5590b454df43411e622ee01eed430", mimeType: "text/csv"}],
    ["obesity-2008-2018.csv", {url: "https://static.observableusercontent.com/files/c9b72b506c57dbcca8ff470f4f631ca463aa4abf0b78907743b1913c1c86926ba6f16d87afd830b1677d00a0f4a238d7dab43fc4dcf6e9fce064a389c39d5012", mimeType: "text/csv"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("viewof year")).define("viewof year", ["Inputs","Event"], _year);
  main.variable(observer("year")).define("year", ["Generators", "viewof year"], (G, _) => G.input(_));
  main.variable(observer()).define(["Legend","chart"], _3);
  main.variable(observer("chart")).define("chart", ["d3","data","topojson","us"], _chart);
  main.variable(observer()).define(["chart","year"], _5);
  main.variable(observer("data")).define("data", ["FileAttachment"], _data);
  main.variable(observer("us")).define("us", ["FileAttachment"], _us);
  main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
  return main;
}
