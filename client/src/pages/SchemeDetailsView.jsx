const decodeEntities = (str) =>
  str
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

const cleanRichText = (raw) => {
  if (!raw) return [];
  let text = String(raw);
  text = text.replace(/<\s*br\s*\/?>/gi, "\n");
  text = text.replace(/<\/\s*(p|div|li|ul|ol|h[1-6]|tr)\s*>/gi, "\n");
  text = text.replace(/<[^>]+>/g, " ");
  text = decodeEntities(text);
  text = text.replace(/[*_`>#]/g, "");
  text = text.replace(/\s*\d+\.\s+/g, "\n");
  text = text.replace(/[ \t]+/g, " ");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
};

const RichText = ({ text }) => {
  const lines = cleanRichText(text);
  if (lines.length === 0) return null;
  if (lines.length === 1) return <p>{lines[0]}</p>;
  return (
    <ul className="block__list">
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
};

const SchemeDetailsView = ({ scheme, onBackNavigate }) => {
  if (!scheme) {
    return (
      <div className="view section">
        <div className="container container--narrow empty">
          <div className="empty__mark">◦</div>
          <h3 className="display">No scheme selected</h3>
          <p>Head back and choose a scheme to read its full details.</p>
          <button type="button" className="btn btn--outline" onClick={onBackNavigate}>
            <span className="arw">←</span> Go back
          </button>
        </div>
      </div>
    );
  }

  const applyUrl =
    scheme.applicationLink?.trim() ||
    scheme.sourceUrl?.trim() ||
    `https://www.myscheme.gov.in/search?q=${encodeURIComponent(scheme.name)}`;

  const stateLabel =
    scheme.state && scheme.state !== "all"
      ? scheme.state.charAt(0).toUpperCase() + scheme.state.slice(1)
      : "All India";

  return (
    <div className="view article">
      <div className="container container--wide">
        <button className="back-link" onClick={onBackNavigate}>
          <span className="arw">←</span> Back
        </button>

        <div className="article__layout">
          <div className="article__main">
            <div className="article__meta">
              {scheme.category && (
                <span className="meta-pill meta-pill--accent">{scheme.category}</span>
              )}
              <span className="meta-pill">{stateLabel}</span>
              {scheme.isScholarship && (
                <span className="meta-pill meta-pill--scholar">Scholarship</span>
              )}
            </div>

            <h1 className="article__title display">{scheme.name}</h1>
            <p className="article__ministry">{scheme.ministry || "Ministry not specified"}</p>

            <div className="article__body">
              {scheme.description && (
                <div className="block block--lede">
                  <h3>About this scheme</h3>
                  <RichText text={scheme.description} />
                </div>
              )}

              {scheme.eligibility && (
                <div className="block">
                  <h3>Eligibility details</h3>
                  <RichText text={scheme.eligibility} />
                </div>
              )}

              {scheme.benefits && (
                <div className="block">
                  <h3>Benefits</h3>
                  <RichText text={scheme.benefits} />
                </div>
              )}

              {scheme.documentsRequired && (
                <div className="block">
                  <h3>Documents required</h3>
                  <RichText text={scheme.documentsRequired} />
                </div>
              )}

              {scheme.tags?.length > 0 && (
                <div className="block">
                  <h3>Tagged</h3>
                  <div className="tag-row">
                    {scheme.tags.map((tag, i) => (
                      <span key={`${tag}-${i}`} className="rcard__tag">{tag}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <aside className="rail">
            <h4>Ready to apply?</h4>
            <p>
              Applications are handled on the official portal. Verify the details there
              before you submit.
            </p>
            <a
              href={applyUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn--primary btn--block"
            >
              Open on MyScheme <span className="arw">↗</span>
            </a>

            {scheme.sourceUrl && (
              <a
                href={scheme.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="rail__link"
              >
                View source listing ↗
              </a>
            )}

            <p className="rail__note">
              Scheme Companion only surfaces and links to government schemes — we don't
              process applications or collect application data.
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
};

export default SchemeDetailsView;
