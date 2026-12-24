import json

import httpx
import pytest

from app import places


def test_listings_and_markers_with_a_position_are_read():
    text = """{{eat
| name=[[w:Tai Tong|Tai Tong]] '''Restaurant''' | alt=大东酒楼 | url=https://a.org/?x=1
| lat=5.41760 | long=100.33466 | content=Try {{MYR|10}} | extra
}} {{marker|type=see|name=Fort Cornwallis|lat=5.4206|long=100.3437}}
{{see | name=No position | lat= | long= }} {{see|name=Broken|lat=5.4 N|long=100}} {{sea|name=Other|lat=1|long=1}}
<!-- {{eat|name=Closed|lat=1|long=1}} --> {{Drink|name=Antarabangsa&nbsp;Enterprise|lat=5.4|long=100.3}}"""
    assert list(places.listings(text)) == [
        ("Tai Tong Restaurant", 100.33466, 5.4176), ("Fort Cornwallis", 100.3437, 5.4206), ("Antarabangsa Enterprise", 100.3, 5.4)]


def test_an_unfinished_template_does_not_stop_the_run():
    assert list(places.listings("{{eat|name=Open|lat=1|long=2")) == []


def test_the_centre_comes_from_the_geo_template():
    assert places.centre("text {{geo|5.4|100.3|zoom=12}}") == (100.3, 5.4)
    assert places.centre("text") is None


def test_long_replies_are_joined_and_redirects_followed():
    def answer(request):
        page = lambda title, text=None: {"title": title, **({"revisions": [{"slots": {"main": {"content": text}}}]} if text else {})}
        if "rvcontinue" in request.url.params:
            return httpx.Response(200, json={"query": {"pages": [page("New"), page("B", "two")]}})
        return httpx.Response(200, json={"continue": {"rvcontinue": "1", "continue": "||"}, "query": {
            "redirects": [{"from": "Old", "to": "New"}], "pages": [page("New", "one"), page("B")]}})
    client = httpx.Client(transport=httpx.MockTransport(answer))
    assert places.fetch_wikitext(["Old", "B"], client, sleep=lambda _: None) == {"Old": "one", "B": "two"}
    with pytest.raises(RuntimeError, match="no article 'C'"):
        places.fetch_wikitext(["C"], client, sleep=lambda _: None)


def test_files_hold_each_name_once_and_nothing_far_away(tmp_path, monkeypatch):
    monkeypatch.setattr(places, "PLACES", {"George Town": {"country": "Malaysia", "articles": ["Penang Hill"]}})
    spot = "{{see|name=%s|lat=5|long=100}}"
    index, files = places.build({"George Town": "{{geo|5|100}}{{see|name=Slip|lat=5|long=10}}" + spot % "Fort", "Penang Hill": spot % "fort" + spot % "Café"})
    places.write(index, files, tmp_path)
    assert json.loads((tmp_path / "index.json").read_text()) == [
        {"name": "George Town", "country": "Malaysia", "file": "george-town", "centre": [100.0, 5.0]}]
    assert json.loads((tmp_path / "george-town.json").read_text(encoding="utf-8")) == [["Café", 100.0, 5.0], ["Fort", 100.0, 5.0]]
