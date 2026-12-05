# Filing evaluation: the AI, similar documents, or both

How well new documents get the correspondent, document type and tags their archive uses, with
`e2e/classify-eval/run.ts` (test archive: `corpus.ts`). Measured on 2026-12-05.

## Setup

- A household archive with the filing habits of its owner: short correspondent names that differ
  from the letterheads ("Stadtwerke München" for "SWM Versorgungs GmbH", "Rundfunkbeitrag" for the
  "Beitragsservice"), own tag names ("Internet & Telefon", "Nebenkosten") and tag pairs (the health
  insurance certificate for the tax return gets "Gesundheit" and "Steuer"). 16 senders, 28 kinds of
  letters, some scanned with OCR errors.
- 72 new documents to file: 56 from senders the archive has, 16 from senders it has never seen
  (among them "Stadtwerke Augsburg" next to "Stadtwerke München", and a dentist next to the known GP).
- The similar documents: the 10 nearest in the search index of "Ask your archive" (local
  embeddings, Xenova/multilingual-e5-small), the new document embedded as a passage.
- The analysis: `analyzeContent` with the default settings and prompt of 4.9.1, models
  gpt-4.1-mini and gpt-6-luna.

Variants: **A** default settings ("Use existing data" off) · **X** "Use existing data" on (the prompt
lists tags, correspondents and types) · **C** A plus the similar documents (how they are filed, as a
block in the user message) · **CX** X plus the similar documents · **B** the similar documents alone
(majority of 10; tags that half of them have) · **D** CX, correspondent and type taken from the
similar documents when 8 of 10 agree · **E** X with the rule of D.

## Results

### Archive with 157 documents (seed 1096)

| Variant | Correspondent (known) | Correspondent (new) | Duplicates | Wrong existing | Type | Tags F1 | Tags exact | Prompt tokens | ms | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B | 89.3 % | 0.0 % | 0.0 % | 10.7 % | 87.5 % | 81.1 % | 52.8 % | - | - | 0 |
| A gpt-4.1-mini | 28.6 % | 100.0 % | 71.4 % | 0.0 % | 51.4 % | 25.3 % | 0.0 % | 783 | 1227 | 0 |
| X gpt-4.1-mini | 64.3 % | 100.0 % | 35.7 % | 0.0 % | 87.5 % | 79.3 % | 51.4 % | 944 | 1146 | 0 |
| C gpt-4.1-mini | 98.2 % | 100.0 % | 1.8 % | 0.0 % | 91.7 % | 81.2 % | 61.1 % | 856 | 1168 | 0 |
| CX gpt-4.1-mini | 100.0 % | 100.0 % | 0.0 % | 0.0 % | 93.1 % | 94.1 % | 86.1 % | 1017 | 1167 | 0 |
| D gpt-4.1-mini | 100.0 % | 56.3 % | 0.0 % | 0.0 % | 95.8 % | 94.1 % | 86.1 % | 1017 | 1167 | 0 |
| E gpt-4.1-mini | 94.6 % | 56.3 % | 5.4 % | 0.0 % | 90.3 % | 79.3 % | 51.4 % | 944 | 1146 | 0 |
| A gpt-6-luna | 39.3 % | 100.0 % | 60.7 % | 0.0 % | 43.1 % | 19.9 % | 0.0 % | 781 | 1400 | 0 |
| X gpt-6-luna | 94.6 % | 100.0 % | 5.4 % | 0.0 % | 87.5 % | 85.7 % | 63.9 % | 942 | 1439 | 0 |
| C gpt-6-luna | 94.6 % | 100.0 % | 5.4 % | 0.0 % | 87.5 % | 82.0 % | 58.3 % | 854 | 1464 | 0 |
| CX gpt-6-luna | 100.0 % | 100.0 % | 0.0 % | 0.0 % | 94.4 % | 92.0 % | 77.8 % | 1015 | 1333 | 0 |
| D gpt-6-luna | 100.0 % | 56.3 % | 0.0 % | 0.0 % | 97.2 % | 92.0 % | 77.8 % | 1015 | 1333 | 0 |
| E gpt-6-luna | 94.6 % | 56.3 % | 5.4 % | 0.0 % | 90.3 % | 85.7 % | 63.9 % | 942 | 1439 | 0 |

### Same, another archive (seed 7)

| Variant | Correspondent (known) | Correspondent (new) | Duplicates | Wrong existing | Type | Tags F1 | Tags exact | Prompt tokens | ms | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B | 89.3 % | 0.0 % | 0.0 % | 10.7 % | 87.5 % | 80.9 % | 52.8 % | - | - | 0 |
| A gpt-4.1-mini | 28.6 % | 100.0 % | 71.4 % | 0.0 % | 54.2 % | 25.4 % | 0.0 % | 784 | 1214 | 0 |
| X gpt-4.1-mini | 62.5 % | 100.0 % | 37.5 % | 0.0 % | 83.3 % | 80.2 % | 51.4 % | 945 | 1141 | 0 |
| C gpt-4.1-mini | 87.5 % | 100.0 % | 12.5 % | 0.0 % | 91.7 % | 81.3 % | 61.1 % | 856 | 1168 | 0 |
| CX gpt-4.1-mini | 100.0 % | 93.8 % | 0.0 % | 0.0 % | 91.7 % | 94.4 % | 84.7 % | 1017 | 1150 | 0 |
| D gpt-4.1-mini | 100.0 % | 31.3 % | 0.0 % | 0.0 % | 94.4 % | 94.4 % | 84.7 % | 1017 | 1150 | 0 |
| E gpt-4.1-mini | 94.6 % | 37.5 % | 5.4 % | 0.0 % | 86.1 % | 80.2 % | 51.4 % | 945 | 1141 | 0 |
| A gpt-6-luna | 39.3 % | 100.0 % | 60.7 % | 0.0 % | 45.8 % | 22.3 % | 0.0 % | 782 | 1495 | 0 |
| X gpt-6-luna | 98.2 % | 100.0 % | 1.8 % | 0.0 % | 87.5 % | 84.8 % | 63.9 % | 943 | 1413 | 0 |
| C gpt-6-luna | 98.2 % | 100.0 % | 1.8 % | 0.0 % | 93.1 % | 80.2 % | 55.6 % | 854 | 1353 | 0 |
| CX gpt-6-luna | 100.0 % | 100.0 % | 0.0 % | 0.0 % | 94.4 % | 92.8 % | 80.6 % | 1015 | 1248 | 0 |
| D gpt-6-luna | 100.0 % | 37.5 % | 0.0 % | 0.0 % | 97.2 % | 92.8 % | 80.6 % | 1015 | 1248 | 0 |
| E gpt-6-luna | 98.2 % | 37.5 % | 1.8 % | 0.0 % | 90.3 % | 84.8 % | 63.9 % | 943 | 1413 | 0 |

### Young archive: at most 2 letters of each kind (56 documents)

| Variant | Correspondent (known) | Correspondent (new) | Duplicates | Wrong existing | Type | Tags F1 | Tags exact | Prompt tokens | ms | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B | 82.1 % | 0.0 % | 0.0 % | 17.9 % | 66.7 % | 53.0 % | 25.0 % | - | - | 0 |
| A gpt-4.1-mini | 25.0 % | 100.0 % | 75.0 % | 0.0 % | 55.6 % | 25.4 % | 0.0 % | 783 | 1339 | 0 |
| X gpt-4.1-mini | 60.7 % | 100.0 % | 39.3 % | 0.0 % | 84.7 % | 83.3 % | 58.3 % | 944 | 1126 | 0 |
| C gpt-4.1-mini | 89.3 % | 100.0 % | 10.7 % | 0.0 % | 88.9 % | 76.9 % | 51.4 % | 871 | 1187 | 0 |
| CX gpt-4.1-mini | 100.0 % | 87.5 % | 0.0 % | 0.0 % | 91.7 % | 89.6 % | 73.6 % | 1032 | 1152 | 0 |
| D gpt-4.1-mini | 100.0 % | 87.5 % | 0.0 % | 0.0 % | 91.7 % | 89.6 % | 73.6 % | 1032 | 1152 | 0 |
| E gpt-4.1-mini | 60.7 % | 100.0 % | 39.3 % | 0.0 % | 84.7 % | 83.3 % | 58.3 % | 944 | 1126 | 0 |
| A gpt-6-luna | 39.3 % | 100.0 % | 60.7 % | 0.0 % | 44.4 % | 23.0 % | 0.0 % | 781 | 1490 | 0 |
| X gpt-6-luna | 98.2 % | 100.0 % | 1.8 % | 0.0 % | 87.5 % | 85.1 % | 63.9 % | 942 | 1484 | 0 |
| C gpt-6-luna | 96.4 % | 100.0 % | 3.6 % | 0.0 % | 87.5 % | 70.2 % | 36.1 % | 869 | 1330 | 0 |
| CX gpt-6-luna | 100.0 % | 100.0 % | 0.0 % | 0.0 % | 95.8 % | 87.6 % | 66.7 % | 1030 | 1317 | 0 |
| D gpt-6-luna | 100.0 % | 100.0 % | 0.0 % | 0.0 % | 95.8 % | 87.6 % | 66.7 % | 1030 | 1317 | 0 |
| E gpt-6-luna | 98.2 % | 100.0 % | 1.8 % | 0.0 % | 87.5 % | 85.1 % | 63.9 % | 942 | 1484 | 0 |

## Findings

1. **"Use existing data" is the biggest lever, and it is off by default.** Without it the AI does
   not know the names of the archive: 60 to 75 % of the documents from known senders get a new,
   duplicate correspondent ("SWM Versorgungs GmbH", "Telekom Deutschland"), and no document gets
   exactly the tags the archive uses.
2. **The similar documents on top (CX) are best in every run:** correspondents of known senders
   100 %, types 92 to 96 %, tags F1 88 to 94 %; exactly the right tags for 67 to 86 % of the
   documents instead of 51 to 64 % with X. The smaller model gains most.
3. **Taking over from the similar documents without the AI (D, E) is harmful:** new senders are
   filed under a known one ("Stadtwerke Augsburg" as "Stadtwerke München"); only 31 to 56 % of them
   right where 8 of 10 neighbours agree.
4. **The similar documents alone (B) are no replacement:** good for known senders (82 to 89 %),
   but they cannot name a new sender or a new tag, nor give a title or date.
5. **Risk:** the smaller model sometimes follows the block too readily (a dentist filed under the
   known GP: 1 to 2 of 16 new-sender documents with gpt-4.1-mini, none with gpt-6-luna).
6. **Cost:** about 70 more prompt tokens per document (+8 %) and one embedding of the new document.

## Limits

- The test archive is made up and its letters follow templates, so documents of one sender are
  very alike; real archives are more varied. The names that differ from the letterheads are
  deliberate (real archives have such habits), and they are where the similar documents help most.
- Only two OpenAI models; small local models (Ollama) were not measured. They may gain more, or
  follow the block too readily.
- 72 documents per run, one run per archive: differences of a few points are within the noise.
- The block needs the embeddings of "Ask your archive".
