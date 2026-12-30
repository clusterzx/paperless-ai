# Search, tags and metadata

← [Documentation](README.md)

## Search syntax (Documents)

Words search title and text; every word must be there. Add filters as `key:value`; a `-` in front leaves out (`-tag:erledigt`, `-werbung`). The search box completes keys and names, has a help panel (**?**), and shows below it what was understood, or that a name does not exist ("No tag ...").

With the built-in archive:

- The beginning of a word is enough for the last word (`rec` finds "Rechnung", `20` finds "2024") and for words of four letters or more. Their endings do not count: `rechnungen` finds "Rechnung", `miller` also "million".
- Words of five letters or more are also found **inside of other words**: `rechnung` finds "Stromrechnung" and "Abrechnung", `vertrag` "Mietverträge". With four letters only at the end: `haus` finds "Krankenhaus". To find a word only on its own, put it in quotes. A `-` leaves out only what begins with the word: `-rechnung` keeps "Stromrechnung", `-stromrechnung` leaves it out.
- Sorted by relevance, documents with all words in the title come first, then those with the words in the text, tags or notes, then those with only a part of a word.
- **Quotes** find exactly these words next to each other: `"Example Ltd"`, `title:"Strom 2024"`, and `-"Example Ltd"` leaves out only documents with both words together. A single word in quotes is searched exactly as typed.
- Names with single letters such as `A&B` or `E.ON` stay together.

```
rechnung tag:steuer -tag:erledigt from:adac type:vertrag title:"Strom 2024" created:2024-03 asn:17
```

| Key (also) | Meaning | Example |
| --- | --- | --- |
| `title:` (`titel:`) | words in the title | `title:"Strom 2024"` |
| `text:` (`content:`, `body:`, `inhalt:`) | words in the text of the document | `text:kündigung` |
| `correspondent:` (`from:`, `sender:`, `von:`, `korrespondent:`) | correspondent, part of the name is enough | `from:adac` |
| `tag:` (`tags:`) | has this tag; several `tag:` must all match | `tag:steuer` |
| `type:` (`doctype:`, `documenttype:`, `typ:`, `dokumenttyp:`) | document type | `type:rechnung` |
| `created:` (`date:`, `datum:`, `erstellt:`) | document date | `created:2024-03` |
| `added:` (`hinzugefügt:`) | added to the archive | `added:>2025-01-01` |
| `asn:` | archive serial number | `asn:17` |
| `id:` | document ids | `id:120,121` |
| `library:` (`lib:`, `bibliothek:`) | library (built-in archive) | `library:familie` |

**Dates:** `2024`, `2024-03`, `2024-03-15`, `15.03.2024`, `03.2024`, with `>`, `>=`, `<`, `<=` in front, ranges `2023..2024`, and `today` / `yesterday` (`heute` / `gestern`).

With Paperless-ngx as the archive, words can only be left out next to words to search for, and leaving out title words (`-title:`) needs the built-in archive.

## Filters and views (Documents)

The filters for tags, correspondent, document type, date and library sit in a panel on the left. The two buttons next to the sorting put them **on top** instead, as a row of dropdowns like in Paperless-ngx, which leaves the full width to the list; a number on a dropdown counts its chosen filters. On top, the search, the filters and the view buttons stay at the top while the list scrolls; the pin next to the two buttons lets them scroll away with the list instead (kept in the browser). **Tags have three states:** a click shows the documents with the tag, a second click **excludes** it (documents without it, the tag struck through in red), a third click takes it out of the filter. In the search box, `-tag:name` does the same. With two or more tags chosen, **Any tag / All tags** above the list of tags decides whether a document needs one of them or every one of them (`tag:a tag:b` in the search box is "all"). The numbers next to the entries count the documents of the other filters: a correspondent, type, library or tag chosen as "any of these" keeps the others visible with their numbers, so a second one can be added (tags with *All tags* count within the choice: they show what narrows it down further).

Above the list, every filter in use has a chip, also one that comes from a saved view or a link (library, storage path, date added, custom fields), with "or" or "and" between the values of one filter. Each chip has its own x; *Clear all* removes every filter and the search. The x in the search box empties it.

*Save view* keeps the filters and the search in use under a name, in the sidebar and above the list. The pencil at a view (in the sidebar when you point at it) renames it, takes it out of the sidebar or deletes it; the documents stay as they are. Views belong to your account.

In the **grid** view, **S / M / L** set the size of the tiles, each with its role: **S** to scan many documents at once, **M** for every day, **L** to check a document without opening it. As the cards of Paperless-ngx, a tile shows *Correspondent: Title* (the correspondent in bold in the accent colour; two lines in S, three in M, the whole title as a tooltip), the tags under it (not in S), then the document type and the date. The number of pages is a badge at the bottom right of the thumbnail, where letters have footer text rather than the logo of the letterhead (in S and M it moves up while the buttons show), and the status shows only when a document needs a look (not analysed yet, or the analysis failed). S and M show most of the first page and the buttons to open, preview and download the document over the thumbnail when you point at the tile (on touch screens always); L shows the whole page and keeps the buttons below. **L** also shows, during a search, where the text matched, and in one line its custom fields, storage path, the day it was added and the number of notes (what does not fit is in the tooltip). In the built-in archive, the arrows on an L thumbnail turn its pages. A click on the correspondent or a tag of a tile, or on the correspondent, type or a tag in the list, filters the list by it (a second click takes it out again); the title opens the document. These choices, and whether the documents show as a list or as tiles, are kept in the browser (a view in the address, e.g. of a saved view, comes first). On small screens the filters open from the **Filters** button. The round button on the edge of the sidebar folds it to its icons (their names show as tooltips), which leaves more room for the documents; that too is kept in the browser.

A document opened from the list shows **its place in it** next to *Documents* ("3 of 47"), with arrows to the previous and the next one: same search, filters and order. The arrow keys **←** and **→** do the same, except while a field, a tab or the PDF has the focus. The open tab (details, text, notes ...) stays, and unsaved changes are asked about first. The order is the one from when the document was opened: a document that no longer matches after an edit keeps its place, so a list such as "without a correspondent" can be worked through one by one. *Documents* and the back button lead to the list. A document opened in a new tab, from a link or from another page has no place in a list.

Tags show in their colour, as filled chips with black or white text, whichever reads better: the colour set under *Tags & metadata* (with Paperless-ngx: the colour of the tag there), or else one picked by the name, so a tag always looks the same. As in Paperless-ngx, the correspondent stands in bold in the accent colour: above the title on the tiles, in its own column in the list. Selected documents get a frame or a bar in the accent colour; deleting, removing and revoking are red everywhere.

## Bold & high contrast

The account menu (bottom left, *Account & appearance*) has the style **Bold & high contrast**, in light and dark: clearly separated areas (darker sidebar, grey page, white cards with stronger borders and shadows, the filters as a panel of their own), text of at least 7:1 contrast (WCAG AAA), and buttons, links and switches in the accent colour instead of grey. With the dark theme, the thumbnails of the documents are inverted as in Paperless-ngx (dark pages with light text, colours kept), so they do not glare on the dark page. It is kept with your account, so it applies on every device you sign in on. Until you choose, it follows the system's *increased contrast* setting.

## The face of the logo

The logo at the top left shows what is going on: its face changes and moves while something runs or needs attention. Point at it to read what it is.

| Face | Meaning |
| --- | --- |
| Two open eyes | nothing to do |
| Magnifying glass | searches the documents or scans the archive |
| Three dots | thinks: analyses or reads documents, uploads files, tests a workflow |
| Smiling eyes | writes an answer in the chat |
| Two crosses | something failed, or a service does not answer (Paperless-ngx, the AI provider, the OCR model) |
| Closed eyes | processing is paused, or waits because of a rate limit |

The logo has the accent colour chosen in the account menu. With *reduced motion* set in the system, the face changes but does not move.

## Several documents at once

Tick documents in the list (or *Select all* of a search). **Shift+click** ticks all documents from the last one clicked to this one, in the order shown, in the list and in the tiles; Shift+click on the end of a ticked range unticks it again. The bar at the bottom adds or removes tags, sets the correspondent, type or **storage path**, analyses, runs a workflow, deletes or **downloads** them: one ZIP file with the archived PDFs (where there are any) or the original files, at most 1,000 documents. Documents you cannot read are named in `_errors.txt` inside the ZIP.

The storage path (built-in archive) decides where the files go in the [folder view](built-in-archive.md). Storage paths are added there, with the folder view switched on; until there is one, the dialog says so. A storage path belongs to one library: documents of another library are not changed and are named in the message. *None* gives the documents the template of the folder view again. Each change is in the activity of its document and can be undone there.

## Find duplicates

*Tags & metadata → Find duplicates* suggests tags, correspondents and document types that mean the same: case, punctuation, legal forms (GmbH, AG, & Co. KG …), region words (Deutschland, Europe …), typos and plurals – “ADAC Versicherung” / “ADAC Versicherung AG”, “Rechnung” / “Rechnungen”.

- **Merge** joins a group under one name (it can be changed before merging); **Not the same** is remembered.
- **Merge obvious** merges all certain groups at once; suggestions where one name only continues another (“ADAC” → “ADAC Versicherung”) are listed separately to check.
- **Several at once** (#1143): tick the suggestions (or *Select all* and untick the few you disagree with), then **Merge selected**. A dialog lists every planned merge (“A, B, C → A”, with the names you edited) before anything changes. A group that fails does not stop the others. **Not the same** works for the selection as well.
- **Report:** after merging several groups (also with *Merge obvious*) the card shows per group the merged names, the target, the number of documents changed, or why it was not merged, with a link to the documents of each target. It stays in this browser for a week (*Hide report* removes it).
- **Ask the AI for more** sends only the names (no documents) and finds variants such as “1&1” / “1und1”.
- New AI suggestions use an existing correspondent instead of creating a variant of its name.

## Lists

*Tags & metadata* lists tags, correspondents, document types and custom fields with the number of documents. **Name** and **Documents** sort the list (A–Z / Z–A, most / fewest documents first – kept in the browser); the checkbox in the header selects all shown items, e.g. to merge them.

## Custom fields on the document page

Each type has its input: amounts with a currency (shown as `134,89` + `EUR` in the notation of your browser, stored as `EUR134.89`), dates, yes / no, numbers, the options of a choice field and long text.
