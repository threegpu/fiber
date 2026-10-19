import { Text } from "react-native";
import { Link } from "expo-router";
import { NativeDocument } from "./native-document";
import { documents } from "./content/generated";
export default function Document({ slug }: { slug: string }) {
  const doc = documents.find((doc) => doc.slug === slug);
  return (
    <NativeDocument title={doc?.title ?? "Documentation"}>
      <Text selectable style={{ color: "#a7bad4", lineHeight: 24 }}>
        {doc?.source ?? "Choose a guide from the documentation index."}
      </Text>
    </NativeDocument>
  );
}
export function DocumentationIndex() {
  return (
    <NativeDocument title="Documentation">
      {documents.map((doc) => (
        <Link
          key={doc.slug}
          href={`/docs/${doc.slug}`}
          style={{ color: "#9ce7f3", fontSize: 18 }}
        >
          {doc.section}: {doc.title}
        </Link>
      ))}
    </NativeDocument>
  );
}
