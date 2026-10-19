import { ScrollView } from "react-native";
import Landing from "../../site/landing";

export default function SiteIndex() {
  return (
    <ScrollView style={{ backgroundColor: "#05060b" }} contentContainerStyle={{ flexGrow: 1 }}>
      <Landing />
    </ScrollView>
  );
}
