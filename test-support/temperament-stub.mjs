// Fake AI servers in tests also get the temperament score request sent before each reply.
// These keep it out of their scripted turns and request counts.
export function isTemperamentRequest(body) {
  return (typeof body === 'string' ? body : JSON.stringify(body)).includes("Rate the customer's temperament");
}

// Answers an OpenAI-style score request with a neutral 0. Returns false for any other request.
export function answerTemperament(body, res) {
  if (!isTemperamentRequest(body)) return false;
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '0' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  return true;
}
