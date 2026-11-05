const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const JwtStrategy = require('passport-jwt').Strategy;
const ExtractJwt = require('passport-jwt').ExtractJwt;
const config = require('../core/config');
const userRepository = require('../repositories/userRepository');
const bcrypt = require('bcryptjs');

const jwtOptions = {
  jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
  secretOrKey: config.jwtSecret
};

passport.use(
  new JwtStrategy(jwtOptions, async (payload, done) => {
    try {
      const user = await userRepository.findById(payload.id);
      if (user) {
        return done(null, user);
      }
      return done(null, false);
    } catch (err) {
      return done(err, false);
    }
  })
);

// Verificar que las variables de Google estén definidas, sino puede dar error al iniciar Passport
if (config.google.clientId && config.google.clientSecret) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: config.google.clientId,
        clientSecret: config.google.clientSecret,
        callbackURL: config.google.callbackUrl,
      },
      async (accessToken, refreshToken, profile, done) => {
        try {
          const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
          
          if (!email) {
            return done(new Error('No email found from Google profile'), false);
          }

          // Buscar primero por google_id
          let user = await userRepository.findByGoogleId(profile.id);

          if (!user) {
            // Si no existe por google_id, buscar por email
            user = await userRepository.findByEmail(email);

            if (!user) {
              // Si tampoco existe por email, creamos un nuevo usuario
              // Sin «@» ni espacios: «Correo o usuario» distingue uno del otro por el «@».
              const quitar = (s) => String(s).replace(/[@\s]+/g, '').toLowerCase();
              const username = (profile.displayName ? quitar(profile.displayName) || 'observador' : quitar(email.split('@')[0]) || 'observador')
                + '_' + Math.floor(Math.random() * (profile.displayName ? 1000 : 10000));
              const profile_image = profile.photos && profile.photos[0] ? profile.photos[0].value : null;

              user = await userRepository.createUser({
                username,
                email,
                auth_provider: 'google',
                google_id: profile.id,
                profile_image,
                nombre: (profile.displayName || '').trim().slice(0, 80) || null, // nombre de Google en el primer ingreso
                role: 'user',
                is_verified: true // Google ya comprobó el correo
              });
            } else {
              // Existe por email pero no tenía google_id: Google comprobó ese correo, así que queda verificado.
              if (user.is_verified !== true) user = (await userRepository.marcarVerificado(user.id)) || user;
            }
          }

          // Cuenta existente sin nombre (anterior a la columna): se rellena con el de Google; si ya tiene, no se pisa.
          const nombreGoogle = (profile.displayName || '').trim().slice(0, 80);
          if (!user.nombre && nombreGoogle) user = (await userRepository.rellenarNombreSiVacio(user.id, nombreGoogle)) || user;

          return done(null, user);
        } catch (err) {
          return done(err, false);
        }
      }
    )
  );
} else {
  console.warn('Google OAuth credentials not provided. Google login will fail.');
}

module.exports = passport;
