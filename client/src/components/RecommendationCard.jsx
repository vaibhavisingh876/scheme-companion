import { useState } from "react";

const applyUrlFor = (scheme) =>
  scheme.applicationLink?.trim()
    ? scheme.applicationLink
    : "https://www.myscheme.gov.in";

const formatSchemeText = (value) => {
  const decoded = String(value || "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*p\s*>/gi, "\n\n")
    .replace(/<\s*li\b[^>]*>/gi, "\n• ")
    .replace(/<\s*\/\s*li\s*>/gi, "\n")
    .replace(/<\s*\/\s*(?:div|section|h[1-6])\s*>/gi, "\n\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;|&#x0*a0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/\\r\\n|\\n|\\r/g, "\n")
    .replace(/\\\s*\n/g, "\n")
    .replace(/\r\n?/g, "\n")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|`/g, "");

  return decoded
    .split("\n")
    .map((line) => line.replace(/[\t ]+/g, " ").trim())
    .map((line) => line.replace(/^[-*]\s+/, "• "))
    .join("\n")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
};

const RecommendationCard = ({ scheme, action }) => {
  const [expanded, setExpanded] = useState(false);
  if (!scheme?.name) return null;

  const applyUrl = applyUrlFor(scheme);

  return (
    <article
      className={`rcard${expanded ? " is-expanded" : ""}`}
      onClick={() => setExpanded((value) => !value)}
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setExpanded((value) => !value);
        }
      }}
    >
      <div className="rcard__top">
        <div className="rcard__badges">
          {scheme.category && <span className="tag-cat">{scheme.category}</span>}
          {scheme.isScholarship && <span className="tag-scholar">Scholarship</span>}
        </div>

        <div className="rcard__meta-right">
          {typeof scheme.relevanceScore === "number" && scheme.relevanceScore > 0 && (
            <span className="rcard__score" title="Relevance score, not eligibility probability">
              Relevance {scheme.relevanceScore}
            </span>
          )}
          <span className="rcard__state">
            {scheme.state && scheme.state !== "all"
              ? scheme.state.replace(/^./, (c) => c.toUpperCase())
              : "All India"}
          </span>
        </div>
      </div>

      <h3 className="rcard__name">{scheme.name}</h3>
      {scheme.description && (
        <p className="rcard__desc">{formatSchemeText(scheme.description)}</p>
      )}

      <div
        className={`rcard__expand${expanded ? " is-open" : ""}`}
        aria-hidden={!expanded}
        inert={!expanded}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="rcard__details">
          {scheme.eligibility && <section><h4>Eligibility details</h4><p>{formatSchemeText(scheme.eligibility)}</p></section>}
          {scheme.benefits && <section><h4>Benefits</h4><p>{formatSchemeText(scheme.benefits)}</p></section>}
          {scheme.documentsRequired && <section><h4>Documents required</h4><p>{formatSchemeText(scheme.documentsRequired)}</p></section>}
          {!scheme.eligibility && !scheme.benefits && !scheme.documentsRequired && !scheme.description && <p>More details are available on the official scheme page.</p>}
          <button type="button" className="rcard__collapse" onClick={() => setExpanded(false)}>Collapse details ↑</button>
        </div>
      </div>

      {scheme.tags?.length > 0 && (
        <div className="rcard__tags">
          {scheme.tags.slice(0, 3).map((tag, i) => (
            <span key={`${tag}-${i}`} className="rcard__tag">
              {tag}
            </span>
          ))}
        </div>
      )}

      <div className="rcard__foot">
        <div className="rcard__ministry">
          <span className="lbl">Ministry</span>
          <span className="val" title={scheme.ministry || "Ministry not specified"}>
            {scheme.ministry || "Ministry not specified"}
          </span>
        </div>

        <div className="rcard__side">
          <a
            href={applyUrl}
            target="_blank"
            rel="noreferrer"
            className="rcard__apply"
            onClick={(e) => e.stopPropagation()}
          >
            Apply <span className="arw">↗</span>
          </a>
          {action}
        </div>
      </div>
    </article>
  );
};

export default RecommendationCard;
