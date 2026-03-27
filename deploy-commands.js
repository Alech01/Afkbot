require('dotenv').config();
const { REST } = require('@discordjs/rest');
const { Routes } = require('discord-api-types/v10');

const commands = [
  {
    name: 'afk',
    description: 'Conecta el bot a un canal de voz y se queda ahi 24/7',
    options: [
      {
        name: 'canal',
        description: 'Canal de voz al que unirse',
        type: 7,
        required: true,
        channel_types: [2],
      },
    ],
  },
  {
    name: 'afk-leave',
    description: 'Desconecta el bot del canal de voz AFK',
  },
  {
    name: 'play',
    description: 'Reproduce musica de YouTube o Spotify',
    options: [
      {
        name: 'busqueda',
        description: 'Nombre de cancion, URL de YouTube o URL de Spotify',
        type: 3,
        required: true,
      },
    ],
  },
  {
    name: 'skip',
    description: 'Salta a la siguiente cancion',
  },
  {
    name: 'stop',
    description: 'Para la musica y limpia la cola',
  },
  {
    name: 'queue',
    description: 'Muestra la cola de reproduccion',
  },
  {
    name: 'pause',
    description: 'Pausa la reproduccion',
  },
  {
    name: 'resume',
    description: 'Reanuda la reproduccion',
  },
  {
    name: 'volume',
    description: 'Ajusta el volumen',
    options: [
      {
        name: 'nivel',
        description: 'Volumen del 1 al 100',
        type: 4,
        required: true,
        min_value: 1,
        max_value: 100,
      },
    ],
  },
  {
    name: 'loop',
    description: 'Activa o desactiva el loop de la cola',
  },
  {
    name: 'nowplaying',
    description: 'Muestra la cancion que se esta reproduciendo',
  },
  {
    name: 'serverinfo',
    description: 'Muestra informacion detallada del servidor',
  },
  {
    name: 'avatar',
    description: 'Muestra el avatar de un usuario',
    options: [
      {
        name: 'usuario',
        description: 'Usuario del que ver el avatar',
        type: 6,
        required: false,
      },
    ],
  },
  {
    name: 'avatar-history',
    description: 'Muestra el historial de avatares de un usuario (requiere registros previos)',
    options: [
      {
        name: 'usuario',
        description: 'Usuario del que ver el historial',
        type: 6,
        required: false,
      },
    ],
  },
  {
    name: 'steal-emoji',
    description: 'Roba un emoji o sticker de otro servidor y lo agrega a este',
    options: [
      {
        name: 'emoji',
        description: 'Pega el emoji que quieres robar (puede ser de otro servidor)',
        type: 3,
        required: true,
      },
      {
        name: 'nombre',
        description: 'Nombre para el emoji (opcional)',
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: 'emojis',
    description: 'Lista todos los emojis del servidor',
  },
  {
    name: 'userinfo',
    description: 'Muestra informacion de un usuario',
    options: [
      {
        name: 'usuario',
        description: 'Usuario del que ver la info',
        type: 6,
        required: false,
      },
    ],
  },
  {
    name: 'roleinfo',
    description: 'Muestra informacion de un rol',
    options: [
      {
        name: 'rol',
        description: 'Rol del que ver la info',
        type: 8,
        required: true,
      },
    ],
  },
  {
    name: 'banner',
    description: 'Muestra el banner del servidor o de un usuario',
    options: [
      {
        name: 'usuario',
        description: 'Usuario del que ver el banner (si no se pone, muestra el del servidor)',
        type: 6,
        required: false,
      },
    ],
  },
  {
    name: 'botinfo',
    description: 'Muestra informacion y estadisticas del bot',
  },
  {
    name: 'ping',
    description: 'Muestra la latencia del bot',
  },
  {
    name: 'poll',
    description: 'Crea una encuesta',
    options: [
      {
        name: 'pregunta',
        description: 'La pregunta de la encuesta',
        type: 3,
        required: true,
      },
      {
        name: 'opciones',
        description: 'Opciones separadas por | (ej: Opcion1 | Opcion2 | Opcion3)',
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: 'membercount',
    description: 'Muestra el conteo de miembros del servidor',
  },
  {
    name: 'boosters',
    description: 'Lista los boosters del servidor',
  },
  {
    name: 'invites',
    description: 'Muestra las invitaciones del servidor',
  },
  {
    name: 'channelinfo',
    description: 'Muestra informacion del canal actual',
  },
  {
    name: 'whois',
    description: 'Muestra todos los datos disponibles de un usuario',
    options: [
      {
        name: 'usuario',
        description: 'Usuario del que ver los datos',
        type: 6,
        required: true,
      },
    ],
  },{ name: 'alex', value: 'alex' },
        ],
      },
    ],
  },
  {
    name: 'translate',
    description: 'Traduce texto a otro idioma',
    options: [
      {
        name: 'texto',
        description: 'Texto a traducir',
        type: 3,
        required: true,
      },
      {
        name: 'idioma',
        description: 'Idioma destino (ej: es, en, fr, pt, de, ja)',
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: "lyrics",
    description: "Muestra la letra de la cancion actual o de una cancion especifica",
    options: [
      {
        name: "cancion",
        description: "Nombre de la cancion (opcional)",
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: "google",
    description: "Busca en Google",
    options: [
      {
        name: "busqueda",
        description: "Lo que quieres buscar",
        type: 3,
        required: true,
      },
    ],
  },
  {
    name: 'purge',
    description: 'Borra una cantidad de mensajes del canal',
    options: [
      {
        name: 'cantidad',
        description: 'Cantidad de mensajes a borrar (1-100)',
        type: 4,
        required: true,
        min_value: 1,
        max_value: 100,
      },
    ],
  },
];

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    console.log('Registrando slash commands...');
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
    console.log('Slash commands registrados correctamente.');
  } catch (error) {
    console.error(error);
  }
})();
