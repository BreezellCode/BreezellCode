# Changelog

## 1.0.6

- The package now states the Breezell versions it runs on (all of them), which Breezell 1.4.743 and later check before installing or updating it.
- Built with the current plugin kit (its typings and packing tool). Nothing else changes.

## 1.0.5

- While the model reasons and no text has come yet, Write Doc Comment and Explain Selection say "Thinking… (n characters)" (in the notification, and in Explain's document), instead of showing nothing until the text starts. Uses `onReasoning`; a Breezell without it ignores it, and Doc Writer works as before there.

## 1.0.4

- Write Doc Comment shows the comment as the model writes it, in its progress notification. It still goes into the code only once it is complete and checked.

## 1.0.3

- Write Doc Comment inserts only a comment. Given part of a file, some models answered like a chat ("this looks cut off, here is the rest") and that text went into the code. The request now says what to do next to the code, and an answer that is not a comment in the file's language is not inserted: Doc Writer says so and can show it beside the code. A comment followed by the selected code keeps the comment.

## 1.0.2

- Description, commands and settings in Simplified and Traditional Chinese, Japanese, Korean, Russian, Spanish and Portuguese (Brazil).

## 1.0.1

- README in Simplified and Traditional Chinese, Japanese, Korean, Russian, Spanish and Portuguese (Brazil).

## 1.0.0

- Write Doc Comment and Explain Selection, using the Breezell chat model.
