import { test } from 'node:test';
import assert from 'node:assert/strict';
import { llamarGroq } from '../src/agentes.js';

test('llamarGroq convierte herramientas y respuestas al formato de bloques', async () => {
  process.env.GROQ_API_KEY = 'clave-de-prueba-123456789012345';
  const original = globalThis.fetch;
  const enviados = [];
  globalThis.fetch = async (url, opciones) => {
    enviados.push({ url, cuerpo: JSON.parse(opciones.body), cabeceras: opciones.headers });
    return new Response(JSON.stringify({
      choices: [{ message: { content: null, tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'listar_tablas', arguments: '{}' } },
      ] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const resp = await llamarGroq({
      model: 'llama-3.3-70b-versatile',
      max_tokens: 100,
      system: 'sistema',
      tools: [{ name: 'listar_tablas', description: 'lista', input_schema: { type: 'object', properties: {} } }],
      messages: [
        { role: 'user', content: 'hola' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'x1', name: 'listar_tablas', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: '[]' }] },
      ],
    });
    const cuerpo = enviados[0].cuerpo;
    assert.equal(enviados[0].url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(enviados[0].cabeceras.authorization, 'Bearer clave-de-prueba-123456789012345');
    assert.equal(cuerpo.messages[0].role, 'system');
    assert.equal(cuerpo.messages[2].tool_calls[0].function.name, 'listar_tablas');
    assert.equal(cuerpo.messages[3].role, 'tool');
    assert.equal(cuerpo.messages[3].tool_call_id, 'x1');
    assert.equal(cuerpo.tools[0].type, 'function');
    assert.equal(resp.stop_reason, 'tool_use');
    assert.deepEqual(resp.content, [{ type: 'tool_use', id: 'c1', name: 'listar_tablas', input: {} }]);
  } finally {
    globalThis.fetch = original;
    delete process.env.GROQ_API_KEY;
  }
});
