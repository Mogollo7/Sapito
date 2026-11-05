const authService = require('../services/authService');
const { uploadProfileImage } = require('../services/minioUpload');

const { responderError } = require('../utils/errores');

exports.registrar = async (req, res) => {
  try {
    res.status(201).send(await authService.registrar(req.body, req));
  } catch (err) {
    responderError(res, err, '[registrar]');
  }
};

exports.login = async (req, res) => {
  try {
    res.status(200).send(await authService.login(req.body, req));
  } catch (err) {
    responderError(res, err, '[login]');
  }
};

// Códigos por correo (pedido 001): cada handler devuelve el JSON tal cual o el error con el formato único.
const manejar = (fn, etiqueta) => async (req, res) => {
  try {
    res.status(200).send(await fn(req.body || {}, req));
  } catch (err) {
    responderError(res, err, etiqueta);
  }
};
exports.verificarCorreo = manejar(authService.verificarCorreo, '[verificar-correo]');
exports.reenviarCodigo = manejar(authService.reenviarCodigo, '[reenviar-codigo]');
exports.cambiarCorreoPendiente = manejar(authService.cambiarCorreoPendiente, '[cambiar-correo-pendiente]');
exports.recuperarSolicitar = manejar(authService.recuperarSolicitar, '[recuperar/solicitar]');
exports.recuperarVerificar = manejar(authService.recuperarVerificar, '[recuperar/verificar]');
exports.recuperarNueva = manejar(authService.recuperarNueva, '[recuperar/nueva]');

exports.getMe = async (req, res) => {
  try {
    const user = await authService.getUserById(req.user.id);
    res.status(200).json({ user: { ...user.toJSON(), observations_count: await authService.contarObservaciones(user.id) } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const data = { ...req.body };
    if (req.file) {
      const fs = require('fs');
      const path = require('path');
      const sharp = require('sharp');
      const { v4: uuidv4 } = require('uuid');

      const filename = `profile_${uuidv4()}.webp`;
      const filePath = path.join(__dirname, '../../uploads/profiles', filename);

      const webpBuffer = await sharp(req.file.buffer).webp({ quality: 80 }).toBuffer();
      fs.writeFileSync(filePath, webpBuffer);

      data.profile_image = `/uploads/profiles/${filename}`;
      data.profile_image_blob = webpBuffer;
      try {
        await uploadProfileImage(filePath, filename);
      } catch (minioErr) {
        console.warn('[minio] Perfil no replicado al bucket:', minioErr.message);
      }
    }
    const updatedUser = await authService.updateProfile(req.user.id, data);
    // Cambiar la contraseña sube token_version y cierra las demás sesiones: esta recibe un token nuevo para seguir dentro.
    res.status(200).json({
      message: 'Perfil actualizado correctamente',
      user: updatedUser.toJSON(),
      ...(data.newPassword ? { token: authService.createToken(updatedUser, true) } : {}),
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.aceptarTerminos = async (req, res) => {
  try {
    res.status(200).json(await authService.aceptarTerminos(req.user.id, req.body?.version));
  } catch (err) {
    responderError(res, err, '[terminos]');
  }
};

exports.getPublicProfile = async (req, res) => {
  try {
    const { username } = req.params;
    const profile = await authService.getPublicProfile(username);
    res.status(200).json(profile);
  } catch (err) {
    if (err.message === 'No existe el usuario') {
      return res.status(404).json({ message: err.message });
    }
    res.status(500).json({ message: err.message });
  }
};

exports.toggleFollow = async (req, res) => {
  try {
    const { username } = req.params;
    const result = await authService.toggleFollow(req.user.id, username);
    res.status(200).json(result);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.getFollowStatus = async (req, res) => {
  try {
    const { username } = req.params;
    const result = await authService.getFollowStatus(req.user.id, username);
    res.status(200).json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.listFollowers = async (req, res) => {
  try {
    const { username } = req.params;
    const result = await authService.listFollowers(username);
    res.status(200).json(result);
  } catch (err) {
    if (err.message === 'No existe el usuario') {
      return res.status(404).json({ message: err.message });
    }
    res.status(500).json({ message: err.message });
  }
};

exports.listFollowing = async (req, res) => {
  try {
    const { username } = req.params;
    const result = await authService.listFollowing(username);
    res.status(200).json(result);
  } catch (err) {
    if (err.message === 'No existe el usuario') {
      return res.status(404).json({ message: err.message });
    }
    res.status(500).json({ message: err.message });
  }
};
