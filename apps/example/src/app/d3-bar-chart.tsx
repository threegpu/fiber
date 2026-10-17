import { sceneRoute } from "../components/scene-route";

export default sceneRoute(() => import("../components/d3-bar-chart-scene"), { screenOptions: { headerTransparent: false } });
