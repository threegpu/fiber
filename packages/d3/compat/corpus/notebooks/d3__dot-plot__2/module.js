function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Dot plot</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Dot plot

Percentage of population by age and state. Data: [American Community Survey](/@mbostock/working-with-the-census-api)`
)}

function _order(Inputs,d3,data,Event,invalidation)
{
  const view = Inputs.select(["state", ...d3.union(data.map(d => d.age))], {label: "Order by"});
  const input = view.input;
  const interval = setInterval(() => {
    input.selectedIndex = (input.selectedIndex + 1) % input.length;
    input.dispatchEvent(new Event("input", {bubbles: true}));
  }, 4000);
  const clear = () => clearInterval(interval);
  input.addEventListener("change", clear, {once: true});
  invalidation.then(() => (clear(), input.removeEventListener("change", clear)));
  return view;
}


function _3(Legend,chart){return(
Legend(chart.scales.color, {title: "Age (years)", tickSize: 0})
)}

function _chart(d3,data)
{
  // Extract the categories: states and ages.
  const states = d3.group(data, d => d.state);
  const ages = new Set(data.map(d => d.age));

  // Specify the chart’s dimensions.
  const width = 928;
  const height = states.size * 16;
  const marginTop = 30;
  const marginRight = 10;
  const marginBottom = 10;
  const marginLeft = 10;

  // Prepare the scales for positional and color encodings.
  const x = d3.scaleLinear()
      .domain([0, d3.max(data, d => d.share)])
      .rangeRound([marginLeft, width - marginRight]);
  
  const y = d3.scalePoint()
      .domain(d3.sort(states.keys()))
      .rangeRound([marginTop, height - marginBottom])
      .padding(1);
  
  const color = d3.scaleOrdinal()
      .domain(ages)
      .range(d3.schemeSpectral[ages.size])
      .unknown("#ccc");
  
  // Create the SVG container.
  const svg = d3.create("svg")
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height])
      .attr("style", "max-width: 100%; height: auto;");

  // Create the x axis.
  svg.append("g")
      .attr("transform", `translate(0,${marginTop})`)
      .call(d3.axisTop(x).ticks(null, "%"))
      .call(g => g.append("text")
            .text("population →")
            .attr("fill", "currentColor")
            .attr("transform", `translate(${width - marginRight},0)`)
            .attr("text-anchor", "end")
            .attr("dy", -22)
      )
      .call(g => g.selectAll(".tick line").clone().attr("stroke-opacity", 0.1).attr("y2", height - marginBottom))
      .call(g => g.selectAll(".domain").remove());

  // Add a g container for each state.
  const g = svg.append("g")
      .attr("text-anchor", "end")
      .style("font", "10px sans-serif")
    .selectAll()
    .data(states)
    .join("g")
      .attr("transform", ([state]) => `translate(0,${y(state)})`);

  // Append a grey line to each container.
  g.append("line")
      .attr("stroke", "#aaa")
      .attr("x1", ([, values]) => x(d3.min(values, d => d.share)))
      .attr("x2", ([, values]) => x(d3.max(values, d => d.share)));

  // Append the dots to each container.
  g.append("g")
    .selectAll()
    .data(([, values]) => values)
    .join("circle")
      .attr("cx", (d) => x(d.share))
      .attr("fill", (d) => color(d.age))
      .attr("r", 3.5);

  // Append the label to each container.
  g.append("text")
      .attr("dy", "0.35em")
      .attr("x", ([, values]) => x(d3.min(values, d => d.share)) - 6)
      .text(([state]) => state);

  // Expose an update function that animates the containers to new positions.
  // Expose the color scale for a legend.
  return Object.assign(svg.node(), {
    scales: {color},
    update(names) {
      y.domain(names);
      g.transition()
          .delay((d, i) => i * 10)
          .attr("transform", ([state]) => `translate(0,${y(state)})`);
    }
  });
}


function _update(data,order,d3,chart)
{
  const states = data.filter(order === "state" ? (d) => d.age === "<10" : (d) => d.age === order);
  const index = d3.range(states.length).sort(
    order === "state"
      ? (i, j) => d3.ascending(states[i].state, states[j].state)
      : (i, j) => d3.descending(states[i].share, states[j].share)
  );
  chart.update(d3.permute(states.map((d) => d.state), index));
}


async function _data(FileAttachment,d3)
{
  const data = await FileAttachment("us-population-state-age.csv").csv({typed: true});
  const ages = data.columns.slice(1);
  const total = new Map(data.map(d => [d.name, d3.sum(ages, age => d[age])]));
  return ages.flatMap((age) => data.map((d) => ({state: d.name, age, population: d[age], share: d[age] / total.get(d.name)})));
}


function _8(md){return(
md`Using [Observable Plot](https://observablehq.com/plot)’s concise API, you can create a similar chart with a [dot mark](https://observablehq.com/plot/marks/dot). See the [Plot: Dot plot](https://observablehq.com/@observablehq/plot-dot-plot) example notebook.`
)}

function _9(Plot,data){return(
Plot.plot({
  height: 660,
  x: {axis: "top", percent: true, grid: true},
  y: {axis: null},
  color: {scheme: "spectral", legend: true},
  marks: [
    Plot.ruleX([0]),
    Plot.ruleY(data, Plot.groupY({x1: "min", x2: "max"}, {x: "share", y: "state", sort: {y: "x1"}})),
    Plot.dot(data, {x: "share", y: "state", fill: "age", sort: {color: null}}),
    Plot.text(data, Plot.selectMinX({x: "share", y: "state", z: "state", textAnchor: "end", dx: -6, text: "state"}))
  ]
})
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  main.define("module 1", async () => runtime.module((await import("/@d3/color-legend.js?v=4&resolutions=d81db1e9f5af5a9f@840")).default));
  const fileAttachments = new Map([
    ["us-population-state-age.csv", {url: "https://static.observableusercontent.com/files/cacf3b872e296fd3cf25b9b8762dc0c3aa1863857ecba3f23e8da269c584a4cea9db2b5d390b103c7b386586a1104ce33e17eee81b5cc04ee86929f1ee599bfe", mimeType: "text/csv"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("viewof order")).define("viewof order", ["Inputs","d3","data","Event","invalidation"], _order);
  main.variable(observer("order")).define("order", ["Generators", "viewof order"], (G, _) => G.input(_));
  main.variable(observer()).define(["Legend","chart"], _3);
  main.variable(observer("chart")).define("chart", ["d3","data"], _chart);
  main.variable(observer("update")).define("update", ["data","order","d3","chart"], _update);
  main.variable(observer("data")).define("data", ["FileAttachment","d3"], _data);
  main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
  main.variable(observer()).define(["md"], _8);
  main.variable(observer()).define(["Plot","data"], _9);
  return main;
}
