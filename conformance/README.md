# Check another language

`spam.json` holds texts and the answer that the rule `checknet.not_spam` must give for each one.
With it you can check the rule in a language that we do not test ourselves.

```json
{ "text": "...", "message": "looks like spam" }
```

1. Put [`rules/checknet/spam.proto`](../rules/checknet/spam.proto) on a string field, as in the
   [main README](../README.md#block-spam-with-protovalidate).
2. For each case, set the field to `text` and validate the message.
3. Compare the message of the violation with `message`. An empty `message` means that the text is valid.

All 114 must be the same. The texts are difficult on purpose: empty, exactly at the limit, emoji,
accents, five languages. The answers come from the reference scorer in Python, not from CEL.

If one is different, please open an issue with the language, the version of Protovalidate and the
`text`. If all are the same, tell us too, and we will add the language to the table.
