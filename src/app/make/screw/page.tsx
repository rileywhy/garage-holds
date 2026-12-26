import { LabNav } from "@/features/labs/lab-nav";
import { ScrewLab } from "@/features/screw-lab/screw-lab";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  title: "Screw Lab: add screw holes to any climbing hold STL",
  description:
    "Open a climbing hold STL, place screw or bolt holes on its back, and download it drilled and ready to print.",
  path: "/make/screw",
});

export default function ScrewLabPage() {
  return (
    <main className="main-container lab-page">
      <LabNav current="screw" />
      <div className="page-intro">
        <h1>Screw Lab</h1>
        <p>Open any hold as an STL, place its screw holes and download it.</p>
      </div>
      <ScrewLab />
    </main>
  );
}
