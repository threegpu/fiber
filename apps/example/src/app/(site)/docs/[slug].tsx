import { useLocalSearchParams } from "expo-router";
import DocumentPage from "../../../site/documentation";
import { documents } from "../../../site/content/generated";
export function generateStaticParams() {
  return documents.map(({ slug }) => ({ slug }));
}
export default function DocRoute() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  return <DocumentPage slug={slug} />;
}
