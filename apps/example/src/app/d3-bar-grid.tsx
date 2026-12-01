import { sceneRoute } from "../components/scene-route";

export default sceneRoute(() => import("../components/d3-bar-grid-scene"), { screenOptions: { headerTransparent: false } });
