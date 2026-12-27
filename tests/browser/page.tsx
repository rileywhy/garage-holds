import { createRoot } from "react-dom/client";
import { FileList } from "../../src/features/holds/file-list";
import { MirroredProvider } from "../../src/features/holds/mirrored";
import { StlPreview } from "../../src/features/holds/stl-preview";
import { StlViewer } from "../../src/features/holds/stl-viewer";

// The page tests/browser/stl-previews.test.ts loads: a library card's
// thumbnail and the design page's interactive viewer, each drawing the same
// STL in a colour the test can recognise.
// With ?expired the page starts from a link the server refuses, as a page
// open for over an hour does. With ?design it is a design page instead: the
// viewer beside that design's files, sharing one Mirror switch.
const url = location.search === "?expired" ? "/expired.stl" : "/hold.stl";
const file = { id: "fixture", url, orientation: "x,y,z" };
const frame = { width: 320, height: 300, background: "var(--visual-bg)" };

const modelFile = (name: string) => ({
  id: name,
  name,
  bytes: 1000,
  extension: name.split(".").at(-1)!,
  url: `/${name}`,
  previewUrl: "",
  orientation: "x,y,z",
});

createRoot(document.getElementById("root")!).render(
  location.search === "?design" ? (
    <MirroredProvider>
      <div id="viewer" style={frame}>
        <StlViewer file={file} title="Fixture" color="#18a038" />
      </div>
      <FileList
        files={["hold.stl", "hold.3mf", "sliced.3mf", "hold.step"].map(
          modelFile,
        )}
        hold="fixture"
      />
    </MirroredProvider>
  ) : (
    <div style={{ display: "flex", gap: 16, padding: 16 }}>
      <div id="card" style={frame}>
        <StlPreview file={file} title="Fixture" color="#18a038" />
      </div>
      <div id="viewer" style={frame}>
        <StlViewer file={file} title="Fixture" color="#18a038" />
      </div>
    </div>
  ),
);
