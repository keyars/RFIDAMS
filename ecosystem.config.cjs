// pm2 process definition for the RFIDAMS API (separate from the other apps on the server).
module.exports = {
  apps: [
    {
      name: 'rfidams-api',
      cwd: __dirname + '/apps/api',
      script: 'node_modules/.bin/tsx',
      args: 'src/server.ts',
      env: { NODE_ENV: 'development' },
      max_memory_restart: '600M',
      time: true,
    },
  ],
};
