import { axisBottom } from "d3-axis";
// Types come through d3: it is the dependency whose declarations a consumer gets.
import type { Axis, AxisContainerElement, AxisDomain, AxisScale, BaseType, Selection, Transition } from "d3";

/** A stock bottom axis mapped from local x onto positive z in one child group. */
export function axisDepth<Domain extends AxisDomain>(scale: AxisScale<Domain>): Axis<Domain> {
  const stock = axisBottom(scale);
  const depth = ((context: Parameters<Axis<Domain>>[0]) => {
    const selection = context.selection() as Selection<AxisContainerElement, unknown, null, undefined>;
    const child = selection.selectChildren<SVGGElement, null>("g.depth-axis").data([null]).join("g")
      .attr("class", "depth-axis").attr("transform", "rotateY(-90)");
    if (context === selection) child.call(stock);
    else child.transition(context as unknown as Transition<BaseType, unknown, null, undefined>).call(stock);
  }) as Axis<Domain>;
  for (const method of Object.keys(stock) as (keyof Axis<Domain>)[]) {
    Object.assign(depth, { [method](...args: unknown[]) {
      const value = Reflect.apply(stock[method], stock, args);
      return value === stock ? depth : value;
    } });
  }
  return depth;
}
