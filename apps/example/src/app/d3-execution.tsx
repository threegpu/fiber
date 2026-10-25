import { sceneRoute } from "../components/scene-route";

export default sceneRoute(() => import("../components/d3-execution-scene"), {
  screenOptions: { title: "D3 execution observation", headerTransparent: false },
});
