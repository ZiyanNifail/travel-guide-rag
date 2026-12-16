"""HTTP entrypoint: `uvicorn app.main:app`."""
from .engine import get_engine
from .web import create_app

BRANDING = {
    "title": "Jalan-Jalan",
    "tagline": "A travel concierge for Malaysia and Southeast Asia, grounded in Wikivoyage. Ask in English or Malay.",
    "accent": "#ea580c",
    "examples": [
        "Plan a 3-day food trip in Penang on a budget.",
        "How do I get from KLIA to Kuala Lumpur city centre, and how much does it cost?",
        "KL or Malacca for a weekend with kids?",
        "Apa yang menarik untuk dilawati di Kuching?",
    ],
    "filters": [{"key": "country", "label": "Country", "options": "/api/options/country"},
                {"key": "destination", "label": "Destination", "options": "/api/options/destination"}],
    "meta_fields": ["destination", "section"],
    "stream": True,
    "footer": "Travel content from <a href='https://en.wikivoyage.org'>Wikivoyage</a> contributors, "
              "licensed <a href='https://creativecommons.org/licenses/by-sa/4.0/'>CC BY-SA 4.0</a>; answers "
              "adapted from it are shared under the same licence. Each answer links to its source articles. "
              "Prices and hours change: check before you go.",
}

app = create_app(lambda: get_engine(), BRANDING, allowed_filters=("country", "destination", "section"))


@app.get("/api/options/country")
def country_options() -> list[str]:
    return get_engine().store.distinct("country")


@app.get("/api/options/destination")
def destination_options() -> list[str]:
    return get_engine().store.distinct("destination")
