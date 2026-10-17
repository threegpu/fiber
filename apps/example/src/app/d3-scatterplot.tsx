import { sceneRoute } from "../components/scene-route";

export default sceneRoute(() => import("../components/d3-scatterplot-scene"), { screenOptions: { headerTransparent: false } });
