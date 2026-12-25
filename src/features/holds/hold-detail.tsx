import Link from "next/link";
import {
  ArrowLeft,
  Download,
  FileBox,
  ArrowUpRight,
  Info,
  Pencil,
} from "lucide-react";
import { HoldVisual } from "@/components/hold-art";
import { PhotoGallery } from "./photo-gallery";
import { DownloadLink, MirroredDownload } from "./download-link";
import { SaveButton } from "@/components/save-button";
import { LicenseSummary } from "@/components/license-summary";
import { FeedbackWidget } from "@/features/feedback/feedback-widget";
import { SafetyNote } from "@/features/legal/safety-note";
import { GRADE_BOARD_ANGLE, formatProblemGrade } from "./grades";
import { formatBytes } from "./catalog";
import { ReviewSection } from "@/features/reviews/review-section";
import { DESIGN_METHOD_NOTES } from "./design-method";
import type { Hold, Review } from "./types";

export function HoldDetail({
  hold,
  reviews,
  saved,
  signedIn,
  viewerId,
}: {
  hold: Hold;
  reviews: Review[];
  saved: boolean;
  signedIn: boolean;
  viewerId: string | null;
}) {
  const ownReview =
    reviews.find((review) => review.authorId === viewerId) ?? null;
  const isOwner = viewerId !== null && hold.ownerId === viewerId;
  return (
    <main className="main-container detail-page">
      <Link href="/" className="back-link">
        <ArrowLeft size={15} /> Back to the pile
      </Link>
      <div className="detail-layout">
        <div className="detail-gallery">
          {hold.photos.length ? (
            <PhotoGallery hold={hold} />
          ) : (
            <div className="detail-main-visual">
              <HoldVisual hold={hold} large />
            </div>
          )}
          <div className="gallery-caption">
            <span>
              {hold.photos.length
                ? `${hold.photos.length} ${hold.photos.length === 1 ? "photo" : "photos"} · original model files`
                : "No photos · original model files"}
            </span>
            <span>{hold.license}</span>
          </div>
        </div>
        <div className="detail-summary">
          <p className="eyebrow eyebrow-tags">
            <span className="tag">
              {hold.status === "draft"
                ? "draft · only you can see this"
                : "free grip"}
            </span>
            <span
              className="tag tag-tip"
              data-tip={DESIGN_METHOD_NOTES[hold.designMethod].description}
              aria-label={`${DESIGN_METHOD_NOTES[hold.designMethod].label}. ${DESIGN_METHOD_NOTES[hold.designMethod].description}`}
              tabIndex={0}
            >
              {DESIGN_METHOD_NOTES[hold.designMethod].label}
            </span>
          </p>
          <h1>{hold.title}</h1>
          <p className="detail-creator">
            by <strong>{hold.creator}</strong>
            {isOwner && " (you)"}
          </p>
          <div className="card-tags">
            <span>{hold.type}</span>
            <span>{hold.size}</span>
            <span>{hold.mount}</span>
          </div>
          <p className="detail-description">{hold.description}</p>
          <div className="detail-actions">
            <SaveButton
              id={hold.id}
              title={hold.title}
              saved={saved}
              signedIn={signedIn}
              labeled
            />
            <a href="#files" className="button button-dark">
              View files <ArrowUpRight size={16} />
            </a>
            {isOwner && (
              <Link
                href={`/holds/${hold.id}/edit`}
                className="button button-outline"
              >
                <Pencil size={15} /> Edit details
              </Link>
            )}
          </div>
          <dl className="spec-grid">
            <div>
              <dt>Size</dt>
              <dd>{hold.size}</dd>
            </div>
            <div>
              <dt>Mounting</dt>
              <dd>{hold.mount}</dd>
            </div>
          </dl>
          {hold.problemGrade !== null && (
            <div className="grade-note">
              <span className="grade-value">
                {formatProblemGrade(hold.problemGrade)}
              </span>
              <div>
                <strong>at {GRADE_BOARD_ANGLE}°</strong>
                <p>Creator’s suggested problem grade</p>
              </div>
            </div>
          )}
          <p className="field-hint">
            Grade suggestions are for a 40° board and depend on orientation and
            the rest of the problem.
          </p>
        </div>
      </div>
      <div className="detail-lower">
        <div>
          <section className="detail-section">
            <h2>Printing recipe</h2>
            {hold.recipes.map((recipe, index) => (
              <div className="recipe-card" key={index}>
                <div className="recipe-labels">
                  <span>{recipe.material}</span>
                  {recipe.specialProcess && (
                    <span>{recipe.specialProcess}</span>
                  )}
                </div>
                <p>{recipe.notes || "No print settings provided yet."}</p>
                <dl>
                  {recipe.textureNotes && (
                    <div>
                      <dt>Fuzzy skin / texture notes</dt>
                      <dd className="texture-notes">{recipe.textureNotes}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Finishing / treatment notes</dt>
                    <dd>{recipe.postProcessing || "None specified"}</dd>
                  </div>
                </dl>
              </div>
            ))}
            <p className="context-note">
              <Info size={15} />
              <span>
                Creator recipes and community reports document experience; they
                don’t certify a printed hold’s strength.
              </span>
            </p>
          </section>
          <ReviewSection
            holdId={hold.id}
            reviews={reviews}
            signedIn={signedIn}
            ownReview={ownReview}
          />
        </div>
        <aside>
          <section className="files-panel" id="files">
            <h2>
              <FileBox size={19} /> Model files{" "}
              <span className="result-count">{hold.files.length}</span>
            </h2>
            {hold.files.length ? (
              <ul className="download-list">
                {hold.files.map((file) => (
                  <li key={file.id}>
                    <span className="file-extension">
                      {file.extension.toUpperCase()}
                    </span>
                    <div>
                      <strong title={file.name}>{file.name}</strong>
                      <small>{formatBytes(file.bytes)} · Original file</small>
                    </div>
                    {file.url && file.extension.toLowerCase() === "stl" && (
                      <MirroredDownload
                        url={file.url}
                        name={file.name}
                        hold={hold.id}
                      />
                    )}
                    {file.url ? (
                      <DownloadLink
                        url={file.url}
                        name={file.name}
                        hold={hold.id}
                        extension={file.extension}
                      />
                    ) : (
                      <span className="icon-button" aria-hidden="true">
                        <Download size={18} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small-note">No model files yet.</p>
            )}
            <p className="field-hint">
              Download links are valid for an hour; reload the page for fresh
              ones.
            </p>
            <SafetyNote />
          </section>
          <section className="license-panel">
            <h3>Sharing & license</h3>
            <LicenseSummary license={hold.license} />
            {/* A div, not a p: the widget renders a dialog, which the HTML
                parser would close a paragraph around, breaking hydration. */}
            <div className="detail-report">
              <FeedbackWidget
                label="Report this design"
                icon="report"
                signedIn={signedIn}
                prefill={`Reporting "${hold.title}" (/holds/${hold.id}): `}
              />
            </div>
            {hold.tags.length > 0 && (
              <>
                <h3 className="tags-heading">Design tags</h3>
                <div className="card-tags">
                  {hold.tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              </>
            )}
          </section>
        </aside>
      </div>
    </main>
  );
}
