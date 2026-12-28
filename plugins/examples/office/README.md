# Breezell Office

Spreadsheets, Word documents, presentations, PDF and pictures: open them in Breezell or straight from your computer, work on them by hand, and ask about them in the chat. The plugin never goes online by itself, and nothing else has to be installed.

## What it opens

| Kind | Files | By hand |
| --- | --- | --- |
| Spreadsheets | xlsx, xlsm, xltx, xltm, csv, tsv; also xls, xlsb, ods, et | formulas with recalculation, copy and paste with Excel, fill, sort, filter, formats, charts, tables, conditional formats, input checks, notes, links, names, groups, summary tables, page setup |
| Documents | docx, docm, dotx, dotm; also doc, rtf, odt, wps | pages as on paper, headings, lists, tables, pictures, links, headers and footers, page setup, notes, table of contents, comments, tracked changes |
| Presentations | pptx, pptm, ppsx, potx; also ppt, pps, dps | text, shapes, lines, pictures, tables, charts, layouts, theme, backgrounds, transitions, animations, sections, notes, slide show with a presenter view |
| PDF | pdf | reading, search, highlight, notes, stamps, drawing, signatures, forms, changing printed text and pictures, black-outs, pages, headers, watermarks, passwords |
| Pictures | png, jpg, gif, webp, bmp, avif, ico, tif, svg | zoom, next and previous, turn, mirror, crop, straighten, resize, light and color, drawing, text, mosaic |

All of them can be printed and saved as PDF, and Office files can have a password. Files of an older or other format are saved as a new xlsx, docx, pptx or png; the old file stays as it is.

**New Workbook**, **New Word Document** and **New Presentation** are in the command palette.

## Opening files from your computer

Open such a file here, choose **Open files like these from the system…** in its ☰ menu and pick the kinds of files. A double click then opens such a file in a small window of its own, without the editor. You can take it back at the same place at any time. Windows asks once more for some kinds, such as photos: pick Breezell Office there and choose **Always**.

In the editor, the button at the right end of the bar opens a file in such a window too.

## With the chat

- **Ask in chat** (Ctrl+L) puts the file, or what you selected in it, into the message box as Breezell's own file reference, shown after the file's name: `sales.xlsx:Plan!A1:C10`.
- The Agent can read these files, make new ones and change them. In an open file its changes show at once, are marked, and can be undone as one step.
- A file changed on the disk is shown anew at once. If you have unsaved changes, you are asked which one to keep.

## What it keeps

Saving changes only what was edited. Macros, and anything else the plugin does not show, stay in the file as they are. If something could not be kept, the file is not saved and you are told why. Macros never run. Unsaved work is kept when a window ends unexpectedly, and offered the next time.

## What it cannot do

- **Spreadsheets:** pivot tables are kept but not refreshed; make a summary table instead. The newest kinds of charts show as a box with their title. Replies to comments cannot be written.
- **Documents:** Word 95 and older cannot be read.
- **Presentations:** diagrams (SmartArt) can be seen but not edited. Animations of old ppt files are lost when they are saved as pptx.
- **PDF:** changed text does not flow into the next line, and the words of a scan cannot be changed or searched.
- **Pictures:** no HEIC and no camera raw files. An animation that is edited keeps its first picture only.

## Permissions

Adding file references to the message box, which is on from the start, and offering tools to the Agent, which is asked for when it is first needed. The plugin also works without them.
