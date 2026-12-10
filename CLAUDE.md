# Voice reader

App local que pasa un PDF o un texto a voz. Cómo se arranca, en `README.md`.

## Al cerrar la sesión

Se apunta en el diario del Escaparate, que es donde Javier mira dónde lo dejó. Una entrada por sesión, en frases cortas y llanas:

```sh
curl -s -X POST http://127.0.0.1:4700/api/diario/voice-reader -H 'content-type: application/json' -d '{
  "titulo": "lo que fue la sesión, en una línea",
  "hecho": ["qué se hizo"],
  "decisiones": ["qué se decidió y por qué"],
  "pruebas": [{ "texto": "qué se probó y qué salió" }],
  "ideas": ["lo que quedó colgando"],
  "siguiente": "por dónde se sigue"
}'
```

- Solo van los campos que tengan algo. `siguiente` es lo que sale en grande al volver: una frase que se entienda sin contexto.
- Si el Escaparate no contesta, se dice en la respuesta final; no se guarda en otro sitio.
