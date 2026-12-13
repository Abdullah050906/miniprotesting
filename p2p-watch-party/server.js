const implementation = require('./server/index');

process.once('SIGINT',implementation.shutdown);
process.once('SIGTERM',implementation.shutdown);

const PORT = process.env.PORT || 3000;
implementation.server.listen(PORT, () => {
    console.log(`[P2P Mesh Signaling & NTP Server] Running on http://localhost:${PORT}`);
});

module.exports = implementation;
