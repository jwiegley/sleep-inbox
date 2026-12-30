# The page's bundled font

`inbox-sans.woff2` is the agent inbox's face, used here unchanged: IBM Plex Sans' variable roman (weights 400 to
700, width fixed at 100), subset to Latin and common punctuation, without hinting. `fonts.json` records its source,
its characters and its hash. The page serves it from its own origin; `src/styles/fonts.css` names it "Inbox Sans".

IBM Plex is under the SIL Open Font License 1.1: `LICENSE.txt`, as IBM ships it. The licence reserves the name
"Plex" for the fonts as IBM publishes them, and a subset is a modified version, so the file's own name table says
"Inbox Sans".
