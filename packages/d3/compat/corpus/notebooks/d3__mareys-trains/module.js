// https://observablehq.com/@d3/mareys-trains@366
function _1(md,colors){return(
md`# Marey’s Trains

A recreation of [E.J. Marey](https://en.wikipedia.org/wiki/Étienne-Jules_Marey)’s graphical train schedule. Stations are positioned to scale so that slope encodes speed. This display also reveals when and where <b style="color:${colors.L}">limited service trains</b> are passed by <b style="color:${colors.B}">baby bullets</b>. This type of plot is sometimes called a stringline chart.`
)}

function _days(html)
{
  const values = {
    weekday: d => /^[NLB]$/.test(d.type),
    saturday: d => /^[WS]$/.test(d.type),
    sunday: d => /^[W]$/.test(d.type)
  };
  const form = html`<form><select name=i>
  <option value="weekday">Weekdays
  <option value="saturday">Saturday
  <option value="sunday">Sunday
</select></form>`;
  form.i.onchange = () => {
    form.value = values[form.i.value];
    form.dispatchEvent(new CustomEvent("input"));
  };
  form.value = values[form.i.value];
  return form;
}


function _direction(html)
{
  const values = {
    either: () => true,
    north: d => d.direction === "N",
    south: d => d.direction === "S"
  };
  const form = html`<form><select name=i>
  <option value="either">Either direction
  <option value="north">Northbound
  <option value="south">Southbound
</select></form>`;
  form.i.onchange = () => {
    form.value = values[form.i.value];
    form.dispatchEvent(new CustomEvent("input"));
  };
  form.value = values[form.i.value];
  return form;
}


function _chart(d3,width,height,xAxis,yAxis,data,colors,line,x,y,tooltip)
{
  const svg = d3.create("svg")
      .attr("viewBox", [0, 0, width, height]);

  svg.append("g")
      .call(xAxis);

  svg.append("g")
      .call(yAxis);

  const train = svg.append("g")
      .attr("stroke-width", 1.5)
    .selectAll("g")
    .data(data)
    .join("g");

  train.append("path")
      .attr("fill", "none")
      .attr("stroke", d => colors[d.type])
      .attr("d", d => line(d.stops));

  train.append("g")
      .attr("stroke", "white")
      .attr("fill", d => colors[d.type])
    .selectAll("circle")
    .data(d => d.stops)
    .join("circle")
      .attr("transform", d => `translate(${x(d.station.distance)},${y(d.time)})`)
      .attr("r", 2.5);

  svg.append("g")
      .call(tooltip);

  return svg.node();
}


function _colors(){return(
{
  N: "rgb(34, 34, 34)",
  L: "rgb(183, 116, 9)",
  B: "rgb(192, 62, 29)",
  W: "currentColor",
  S: "currentColor"
}
)}

function _line(d3,x,y){return(
d3.line()
    .x(d => x(d.station.distance))
    .y(d => y(d.time))
)}

function _x(d3,stations,margin,width){return(
d3.scaleLinear()
    .domain(d3.extent(stations, d => d.distance))
    .range([margin.left + 10, width - margin.right])
)}

function _y(d3,parseTime,margin,height){return(
d3.scaleUtc()
    .domain([parseTime("4:30AM"), parseTime("1:30AM")])
    .range([margin.top, height - margin.bottom])
)}

function _xAxis(stations,x,margin,height){return(
g => g
    .style("font", "10px sans-serif")
  .selectAll("g")
  .data(stations)
  .join("g")
    .attr("transform", d => `translate(${x(d.distance)},0)`)
    .call(g => g.append("line")
        .attr("y1", margin.top - 6)
        .attr("y2", margin.top)
        .attr("stroke", "currentColor"))
    .call(g => g.append("line")
        .attr("y1", height - margin.bottom + 6)
        .attr("y2", height - margin.bottom)
        .attr("stroke", "currentColor"))
    .call(g => g.append("line")
        .attr("y1", margin.top)
        .attr("y2", height - margin.bottom)
        .attr("stroke-opacity", 0.2)
        .attr("stroke-dasharray", "1.5,2")
        .attr("stroke", "currentColor"))
    .call(g => g.append("text")
        .attr("transform", `translate(0,${margin.top}) rotate(-90)`)
        .attr("x", 12)
        .attr("dy", "0.35em")
        .text(d => d.name))
    .call(g => g.append("text")
        .attr("text-anchor", "end")
        .attr("transform", `translate(0,${height - margin.top}) rotate(-90)`)
        .attr("x", -12)
        .attr("dy", "0.35em")
        .text(d => d.name))
)}

function _yAxis(margin,d3,y,width){return(
g => g
    .attr("transform", `translate(${margin.left},0)`)
    .call(d3.axisLeft(y)
        .ticks(d3.utcHour)
        .tickFormat(d3.utcFormat("%-I %p")))
    .call(g => g.select(".domain").remove())
    .call(g => g.selectAll(".tick line").clone().lower()
        .attr("stroke-opacity", 0.2)
        .attr("x2", width))
)}

function _tooltip(d3,stops,voronoi,colors,x,y){return(
g => {
  const formatTime = d3.utcFormat("%-I:%M %p");

  const tooltip = g.append("g")
      .style("font", "10px sans-serif");

  const path = tooltip.append("path")
      .attr("fill", "white");

  const text = tooltip.append("text");

  const line1 = text.append("tspan")
      .attr("x", 0)
      .attr("y", 0)
      .style("font-weight", "bold");

  const line2 = text.append("tspan")
      .attr("x", 0)
      .attr("y", "1.1em");

  const line3 = text.append("tspan")
      .attr("x", 0)
      .attr("y", "2.2em");

  g.append("g")
      .attr("fill", "none")
      .attr("pointer-events", "all")
    .selectAll("path")
    .data(stops)
    .join("path")
      .attr("d", (d, i) => voronoi.renderCell(i))
      .on("mouseout", () => tooltip.style("display", "none"))
      .on("mouseover", (event, d) => {
        tooltip.style("display", null);
        line1.text(`${d.train.number}${d.train.direction}`);
        line2.text(d.stop.station.name);
        line3.text(formatTime(d.stop.time));
        path.attr("stroke", colors[d.train.type]);
        const box = text.node().getBBox();
        path.attr("d", `
          M${box.x - 10},${box.y - 10}
          H${box.width / 2 - 5}l5,-5l5,5
          H${box.width + 10}
          v${box.height + 20}
          h-${box.width + 20}
          z
        `);
        tooltip.attr("transform", `translate(${
          x(d.stop.station.distance) - box.width / 2},${
          y(d.stop.time) + 28
        })`);
      });
}
)}

function _voronoi(d3,stops,x,y,width,height){return(
d3.Delaunay
  .from(stops, d => x(d.stop.station.distance), d => y(d.stop.time))
  .voronoi([0, 0, width, height])
)}

function _data(alldata,days,direction){return(
alldata.filter(d => days(d) && direction(d))
)}

function _stations(alldata){return(
alldata.stations
)}

function _stops(d3,data){return(
d3.merge(data.map(d => d.stops.map(s => ({train: d, stop: s}))))
)}

async function _alldata(d3,FileAttachment,parseTime)
{
  const data = d3.tsvParse(await FileAttachment("schedule.tsv").text());

  // Extract the stations from the "stop|*" columns.
  const stations = data.columns
    .filter(key => /^stop\|/.test(key))
    .map(key => {
      const [, name, distance, zone] = key.split("|");
      return {key, name, distance: +distance, zone: +zone};
    });

  return Object.assign(
    data.map(d => ({
      number: d.number,
      type: d.type,
      direction: d.direction,
      stops: stations
          .map(station => ({station, time: parseTime(d[station.key])}))
          .filter(station => station.time !== null)
    })),
    {stations}
  );
}


function _parseTime(d3)
{
  const parseTime = d3.utcParse("%I:%M%p");
  return string => {
    const date = parseTime(string);
    if (date !== null && date.getUTCHours() < 3) date.setUTCDate(date.getUTCDate() + 1);
    return date;
  };
}


function _height(){return(
2400
)}

function _margin(){return(
{top: 120, right: 30, bottom: 120, left: 50}
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["schedule.tsv", {url: "https://static.observableusercontent.com/files/0e3512f9ea4acad93f31139305430732463aeb5662be165d4aa2f4099e6bbf5d6a362f0577d8a2ee051148a4eeec6128ccc9ef243eb0addeb27197d1fb6eaa95", mimeType: "text/tab-separated-values"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md","colors"], _1);
  main.variable(observer("viewof days")).define("viewof days", ["html"], _days);
  main.variable(observer("days")).define("days", ["Generators", "viewof days"], (G, _) => G.input(_));
  main.variable(observer("viewof direction")).define("viewof direction", ["html"], _direction);
  main.variable(observer("direction")).define("direction", ["Generators", "viewof direction"], (G, _) => G.input(_));
  main.variable(observer("chart")).define("chart", ["d3","width","height","xAxis","yAxis","data","colors","line","x","y","tooltip"], _chart);
  main.variable(observer("colors")).define("colors", _colors);
  main.variable(observer("line")).define("line", ["d3","x","y"], _line);
  main.variable(observer("x")).define("x", ["d3","stations","margin","width"], _x);
  main.variable(observer("y")).define("y", ["d3","parseTime","margin","height"], _y);
  main.variable(observer("xAxis")).define("xAxis", ["stations","x","margin","height"], _xAxis);
  main.variable(observer("yAxis")).define("yAxis", ["margin","d3","y","width"], _yAxis);
  main.variable(observer("tooltip")).define("tooltip", ["d3","stops","voronoi","colors","x","y"], _tooltip);
  main.variable(observer("voronoi")).define("voronoi", ["d3","stops","x","y","width","height"], _voronoi);
  main.variable(observer("data")).define("data", ["alldata","days","direction"], _data);
  main.variable(observer("stations")).define("stations", ["alldata"], _stations);
  main.variable(observer("stops")).define("stops", ["d3","data"], _stops);
  main.variable(observer("alldata")).define("alldata", ["d3","FileAttachment","parseTime"], _alldata);
  main.variable(observer("parseTime")).define("parseTime", ["d3"], _parseTime);
  main.variable(observer("height")).define("height", _height);
  main.variable(observer("margin")).define("margin", _margin);
  return main;
}
