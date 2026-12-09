import { useState, useCallback, useEffect } from "react";
import { getAIRecommendations } from "../services/api";
import ProfileCard from "../components/ProfileCard.jsx";
import RecommendationCard from "../components/RecommendationCard.jsx";

const PAGE_SIZE = 8;

const EXAMPLES = [
  "I'm a 22-year-old female student from Delhi looking for scholarships",
  "Farmer from Maharashtra needing crop insurance support",
  "Unemployed youth from Bihar seeking skill training and stipend",
];

const FindSchemes = ({
  onSaveScheme,
  savedIds = [],
  onViewDetails,
  initialResults,
  initialProfile,
  onResultsUpdate,
}) => {
  const [aiMessage, setAiMessage] = useState("");
  const [profile, setProfile] = useState(initialProfile || null);
  const [schemes, setSchemes] = useState(initialResults || []);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(!!initialResults?.length);
  const [error, setError] = useState("");

  useEffect(() => {
    if (initialResults?.length) {
      setSchemes(initialResults);
      setProfile(initialProfile || null);
      setHasSearched(true);
      setVisibleCount(PAGE_SIZE);
    }
  }, [initialResults, initialProfile]);

  useEffect(() => {
    if (onResultsUpdate) onResultsUpdate(schemes, profile);
  }, [schemes, profile, onResultsUpdate]);

  const handleAISearch = async (e) => {
    e.preventDefault();
    if (!aiMessage.trim()) return;

    setLoading(true);
    setError("");
    setHasSearched(true);
    setProfile(null);
    setSchemes([]);
    setVisibleCount(PAGE_SIZE);

    try {
      const response = await getAIRecommendations(aiMessage);
      const newProfile = response?.profile || null;
      const newSchemes = response?.schemes || [];

      setProfile(newProfile);
      setSchemes(newSchemes);
      if (onResultsUpdate) onResultsUpdate(newSchemes, newProfile);
    } catch (err) {
      console.error("AI search failed:", err);
      setError(
        err.response?.data?.error ||
        "Something went wrong while matching. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  const loadMore = useCallback(() => {
    setVisibleCount((prev) => Math.min(prev + PAGE_SIZE, schemes.length));
  }, [schemes.length]);

  const visibleSchemes = schemes.slice(0, visibleCount);
  const remaining = schemes.length - visibleCount;

  const renderScheme = (scheme, index) => {
    const isSaved = savedIds.includes(scheme.id);
    return (
      <div key={`${scheme.id}-${index}`} className="result">
        <RecommendationCard
          scheme={scheme}
          onViewDetails={onViewDetails}
          action={
            <button
              type="button"
              className={`save-btn ${isSaved ? "is-saved" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!isSaved) onSaveScheme(scheme);
              }}
              disabled={isSaved}
            >
              <i>{isSaved ? "✓" : "+"}</i>
              {isSaved ? "Saved" : "Save"}
            </button>
          }
        />
      </div>
    );
  };

  return (
    <div className="view find">
      <div className="container container--narrow" style={{ maxWidth: 900 }}>
        <header className="find__head">
          <span className="kicker">Discovery</span>
          <h1 className="display">
            Find schemes that <em>fit your life.</em>
          </h1>
          <p className="lede">
            Describe your situation in your own words. We'll find schemes that
            may fit your needs.
          </p>
        </header>

        <form className="composer" onSubmit={handleAISearch}>
          <div className="composer__label">
            <span>Your situation</span>
          </div>

          <textarea
            value={aiMessage}
            maxLength={1000}
            onChange={(e) => setAiMessage(e.target.value)}
            placeholder="I'm a 22-year-old engineering student from Delhi, family income around ₹3 lakh, looking for scholarships…"
            rows={4}
            aria-label="Describe your situation"
          />

          <div className="composer__foot">
            <div className="chips">
              <span>Try:</span>
              {EXAMPLES.map((ex) => (
                <button
                  type="button"
                  key={ex}
                  className="chip"
                  onClick={() => setAiMessage(ex)}
                >
                  {ex.length > 48 ? ex.slice(0, 48) + "…" : ex}
                </button>
              ))}
            </div>
            <span className="composer__count">{aiMessage.length}/1000</span>
          </div>

          <div className="composer__submit">
            <span className="hint">
              The more specific you are, the better the matches.
            </span>
            <button
              className="btn btn--primary"
              type="submit"
              disabled={loading || !aiMessage.trim()}
            >
              {loading ? "Matching…" : "Find my schemes"} <span className="arw">→</span>
            </button>
          </div>
        </form>

        {error && (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        )}

        {loading && (
          <div className="matching" role="status" aria-live="polite">
            <div className="matching__dial" aria-hidden="true">
              <span /><span /><span />
            </div>
            <div>
              <h3>Finding your best matches</h3>
              <p>Comparing your profile against every scheme we index…</p>
            </div>
            <div className="matching__bars" aria-hidden="true">
              <i /><i /><i /><i />
            </div>
          </div>
        )}

        {!loading && hasSearched && profile && <ProfileCard profile={profile} />}

        {!loading && hasSearched && schemes.length > 0 && (
          <section className="results">
            <div className="results__head">
              <div>
                <h2 className="display">Recommended for you</h2>
                <p>Relevance scores show how closely a scheme matches your description.</p>
              </div>
              <span className="results__count">
                <b>{schemes.length}</b> {schemes.length === 1 ? "recommendation" : "recommendations"}
              </span>
            </div>

            <div className="results__list">
              {visibleSchemes.map(renderScheme)}
            </div>

            {remaining > 0 && (
              <div className="loadmore">
                <button type="button" className="btn btn--outline" onClick={loadMore}>
                  Load {Math.min(remaining, PAGE_SIZE)} more
                </button>
                <small>
                  Showing {Math.min(visibleCount, schemes.length)} of {schemes.length}
                </small>
              </div>
            )}
          </section>
        )}

        {!loading && hasSearched && schemes.length === 0 && !error && (
          <div className="empty">
            <div className="empty__mark">?</div>
            <h3 className="display">No matching schemes yet</h3>
            <p>
              Try adding more context — your state, occupation, income, or the kind of
              support you're looking for.
            </p>
            <button
              type="button"
              className="btn btn--outline"
              onClick={() => setHasSearched(false)}
            >
              Try a different description
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default FindSchemes;
