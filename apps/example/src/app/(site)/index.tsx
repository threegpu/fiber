import { ScrollView } from "react-native";
import Landing from "../../site/landing";

export default function SiteIndex() {
  return (
    <ScrollView nativeID="threegpu-site-scroll" style={{ backgroundColor: "#05060b" }} contentContainerStyle={{ flexGrow: 1 }}>
      <Landing />
    </ScrollView>
  );
}
