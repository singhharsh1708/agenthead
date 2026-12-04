# Layers

Settings are nested JSON objects. Each layer is applied on top of the ones
before it:

- objects merge key by key, at every depth, so a layer only lists what it
  changes;
- any other value, including lists, replaces the value below it;
- loading never changes a layer: the defaults read at start-up are reused for
  every `load_settings` call, so they must come out of each call unchanged.

A layer cannot delete a key. To turn something off, set it to `false` or
`null` explicitly.
