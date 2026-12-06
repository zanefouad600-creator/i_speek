// Expo Router only needs the standard Expo preset. Do not eject: all native
// configuration lives in app.json / config plugins (Continuous Native Generation).
module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
  };
};
