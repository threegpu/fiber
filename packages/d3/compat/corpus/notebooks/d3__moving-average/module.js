function _1(N,md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Moving average</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Moving average

${N}-day moving average of homicides per day. Data: [City of Chicago](https://data.cityofchicago.org/Public-Safety/Crimes-2001-to-present/ijzp-q8t2)`
)}

function _N(Inputs){return(
Inputs.range([1, 365], {step: 1, label: "Days (N)", value: 100})
)}

function _chart(d3,dates,movingAverage,N)
{
  // Specify the chart’s dimensions.
  const width = 928;
  const height = 500;
  const marginTop = 20;
  const marginRight = 12;
  const marginBottom = 30;
  const marginLeft = 30;

  // Create the temporal scale.
  const x = d3.scaleTime()
    .domain(d3.extent(dates))
    .range([marginLeft, width - marginRight]);

  // Count the events by day.
  const bins = d3.bin()
    .domain(x.domain())
    .thresholds(x.ticks(d3.timeDay))
  (dates);

  // Apply the moving-average transform.
  const values = movingAverage(bins.map(d => d.length), N);

  // Create the vertical scale.
  const y = d3.scaleLinear()
    .domain([0, d3.max(values)]).nice()
    .rangeRound([height - marginBottom, marginTop]);

  // Create the container SVG.
  const svg = d3.create("svg")
      .attr("viewBox", [0, 0, width, height])
      .attr("width", width)
      .attr("height", height)
      .attr("style", "max-width: 100%; height: auto;");

  // Append the axes.
  svg.append("g")
      .attr("transform", `translate(0,${height - marginBottom})`)
      .call(d3.axisBottom(x).tickSizeOuter(0));
  
  svg.append("g")
      .attr("transform", `translate(${marginLeft},0)`)
      .call(d3.axisLeft(y))
      .call(g => g.select(".domain").remove())
      .call(g => g.selectAll(".tick line").clone()
          .attr("x2", width)
          .attr("stroke-opacity", 0.1));

  // Append the area. Ignore invalid values due to an incomplete window
  // at the start of the time period.
  const area = d3.area()
       .defined(d => !isNaN(d))
       .x((d, i) => x(bins[i].x0))
       .y0(y(0))
       .y1(y);

  svg.append("path")
      .attr("fill", "steelblue")
      .attr("d", area(values));

  return svg.node();
}


function _movingAverage(){return(
function movingAverage(values, N) {
  let i = 0;
  let sum = 0;
  const means = new Float64Array(values.length).fill(NaN);
  for (let n = Math.min(N - 1, values.length); i < n; ++i) {
    sum += values[i];
  }
  for (let n = values.length; i < n; ++i) {
    sum += values[i];
    means[i] = sum / N;
    sum -= values[i - N + 1];
  }
  return means;
}
)}

function _dates(d3,FileAttachment)
{
  const parseDate = d3.timeParse("%m/%d/%Y %I:%M:%S %p");
  return FileAttachment("chicago-homicide-dates.csv").csv().then(data => data.map(({date}) => parseDate(date)))
}


function _6(md){return(
md`Or, create this chart with [Observable Plot](/plot/)’s concise API:`
)}

function _7(Plot,dates,N){return(
Plot.areaY(dates, Plot.windowY(N, Plot.binX({ y: "count" }, { x: Plot.identity, interval: "day", fill: "steelblue" })))
  .plot({ y: { grid: true, label: null } })
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["chicago-homicide-dates.csv", {url: "https://static.observableusercontent.com/files/8271ea93a0683bf205b173733f35ecd232a405e45dbd70fa5b4ef239ec7855d0b3596c721a0d84e68e8aab1a9a45b76d78eb37dd198e98e668588d5a527e592d", mimeType: "text/csv"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["N","md"], _1);
  main.variable(observer("viewof N")).define("viewof N", ["Inputs"], _N);
  main.variable(observer("N")).define("N", ["Generators", "viewof N"], (G, _) => G.input(_));
  main.variable(observer("chart")).define("chart", ["d3","dates","movingAverage","N"], _chart);
  main.variable(observer("movingAverage")).define("movingAverage", _movingAverage);
  main.variable(observer("dates")).define("dates", ["d3","FileAttachment"], _dates);
  main.variable(observer()).define(["md"], _6);
  main.variable(observer()).define(["Plot","dates","N"], _7);
  return main;
}
