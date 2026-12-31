"""Modifier le corps d'un brouillon : seul le texte de l'utilisateur change."""
import pytest

from brain.mail_design import render_dedalus_mail
from brain.mail_draft_body import draft_markdown, replace_text, split_draft, text_html

SIGNATURE = '<div id="Signature"><p>Damien <img src="cid:logo"></p></div>'
QUOTE = '<hr tabindex="-1" style="width:98%"><div id="divRplyFwdMsg"><b>De :</b> Ana</div><div>Ancien échange</div>'


def test_only_the_users_text_changes():
    source = f'<html><head><style>p{{}}</style></head><body dir="ltr">\n<div class="wrap"><p>Ancien</p>{SIGNATURE}{QUOTE}</div></body></html>'
    assert split_draft(source).own == '\n<div class="wrap"><p>Ancien</p>'
    assert replace_text(source, "<p>Neuf</p>") == (
        '<html><head><style>p{}</style></head><body dir="ltr"><div class="wrap"><p>Neuf</p>' + SIGNATURE + QUOTE + "</div></body></html>")


@pytest.mark.parametrize("signature", [SIGNATURE, ""])
def test_the_quoted_exchange_can_be_removed(signature):
    source = f"<html><body><div><p>Texte</p>{signature}{QUOTE}</div></body></html>"
    assert replace_text(source, None, keep_quote=False) == f"<html><body><div><p>Texte</p>{signature}</div></body></html>"


@pytest.mark.parametrize("quote", [
    '<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p><b>De :</b> Ana</p></div>',
    '<blockquote type="cite">Ancien</blockquote>', '<div class="gmail_quote">Ancien</div>',
])
def test_quotes_of_other_clients_are_recognized(quote):
    body = split_draft(f"<body><p>Texte</p><hr><p>Suite</p>{quote}</body>")
    assert body.own == "<p>Texte</p><hr><p>Suite</p>" and body.quote


def test_body_without_markers_is_all_editable():
    body = split_draft("<p>Bonjour</p>")
    assert body.own == "<p>Bonjour</p>" and not body.quote and not body.signature
    assert replace_text("", text_html("a <b>\nc\n\nd")) == "<div><p>a &lt;b&gt;<br>c</p><p>d</p></div>"


def test_formatting_survives_an_edit_round_trip():
    text = "Bonjour **Ana**,\n\nVoir [le devis](https://ex.fr/d) :\n\n- lot 1\n- lot *deux*\n\n1. un\n2. deux\n\nMerci\nDamien"
    assert draft_markdown(render_dedalus_mail(text, stripe=False)["html"]) == (text, False)


def test_outlook_lines_and_lost_content():
    assert draft_markdown("<div>Un</div><div><br></div><div>Deux&nbsp;<b>&nbsp;</b></div><style>x</style>") == ("Un\n\nDeux", False)
    assert draft_markdown('<p>Plan</p><img src="cid:x">') == ("Plan", True)
