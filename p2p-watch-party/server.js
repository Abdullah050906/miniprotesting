const implementation = require('./server/index');

const PORT = process.env.PORT || 3000;
implementation.server.listen(PORT, () => {
    console.log(`[P2P Mesh Signaling & NTP Server] Running on http://localhost:${PORT}`);
});

module.exports = implementation;
