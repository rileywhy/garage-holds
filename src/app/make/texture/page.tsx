import { LabNav } from "@/features/labs/lab-nav";
import { StlLab } from "@/features/stl-lab/stl-lab";
import { pageMetadata } from "@/lib/page-metadata";
import type { SearchParams } from "@/features/holds/catalog-query";
import { savedHoldSources } from "@/features/textures/saved-sources";

// The STL Lab. It grew out of the Texture Lab and keeps its address, so
// every link to that still opens.
export const metadata = pageMetadata({
  title: "STL Lab: drill, texture and mirror any climbing hold",
  description:
    "Open any climbing hold STL, add screw and bolt holes automatically or by hand, texture and mirror it, and download it ready to print.",
  path: "/make/texture",
});

export default async function StlLabPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const [query, saved] = await Promise.all([searchParams, savedHoldSources()]);
  const presetId = typeof query.preset === "string" ? query.preset : "";
  const holdId = typeof query.hold === "string" ? query.hold : "";
  const initialPreset = saved.options.find(
    (option) => option.id === `preset:${presetId}`,
  );
  const initialSource = presetId
    ? initialPreset
    : holdId
      ? { link: `/holds/${encodeURIComponent(holdId)}` }
      : undefined;
  return (
    <main className="main-container lab-page">
      <LabNav current="texture" />
      <div className="page-intro">
        <h1>STL Lab</h1>
        <p>
          Start from any hold. Drill it, texture it, mirror it, and download it
          ready to print.
        </p>
      </div>
      <StlLab
        key={presetId || holdId}
        saved={saved}
        initialSource={initialSource}
        initialError={
          presetId && !initialPreset
            ? "This preset is unavailable. Sign in to the account that saved it, or paste a lab link."
            : ""
        }
      />
    </main>
  );
}
