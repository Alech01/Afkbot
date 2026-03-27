require('dotenv').config();
const fetch = require('node-fetch');
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  PermissionFlagsBits,
  ActivityType,
  ChannelType,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
} = require('@discordjs/voice');
const ytdl = require('@distube/ytdl-core');
const ytSearch = require('yt-search');
const SpotifyWebApi = require('spotify-web-api-node');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.GuildEmojisAndStickers,
    GatewayIntentBits.GuildInvites,
  ],
});

const queues = new Map();
const afkConnections = new Map();
const avatarHistory = new Map();

const spotify = new SpotifyWebApi({
  clientId: process.env.SPOTIFY_CLIENT_ID,
  clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
});

async function refreshSpotifyToken() {
  try {
    const data = await spotify.clientCredentialsGrant();
    spotify.setAccessToken(data.body.access_token);
    setTimeout(refreshSpotifyToken, (data.body.expires_in - 60) * 1000);
  } catch (e) {
    console.error('Error Spotify token:', e.message);
  }
}

function getQueue(guildId) {
  if (!queues.has(guildId)) {
    queues.set(guildId, {
      songs: [],
      player: null,
      connection: null,
      loop: false,
      volume: 1,
      current: null,
      textChannel: null,
    });
  }
  return queues.get(guildId);
}

async function searchYouTube(query) {
  const result = await ytSearch(query);
  return result.videos[0] || null;
}

async function resolveSpotify(url) {
  const trackMatch = url.match(/track\/([a-zA-Z0-9]+)/);
  const playlistMatch = url.match(/playlist\/([a-zA-Z0-9]+)/);
  const albumMatch = url.match(/album\/([a-zA-Z0-9]+)/);
  const songs = [];

  if (trackMatch) {
    const track = await spotify.getTrack(trackMatch[1]);
    const t = track.body;
    const video = await searchYouTube(`${t.name} ${t.artists[0].name}`);
    if (video) songs.push({ title: `${t.name} - ${t.artists[0].name}`, url: video.url, duration: video.seconds, thumbnail: video.thumbnail });
  } else if (playlistMatch) {
    const pl = await spotify.getPlaylist(playlistMatch[1]);
    for (const item of pl.body.tracks.items.slice(0, 25)) {
      const t = item.track;
      if (!t) continue;
      const video = await searchYouTube(`${t.name} ${t.artists[0].name}`);
      if (video) songs.push({ title: `${t.name} - ${t.artists[0].name}`, url: video.url, duration: video.seconds, thumbnail: video.thumbnail });
    }
  } else if (albumMatch) {
    const al = await spotify.getAlbum(albumMatch[1]);
    for (const t of al.body.tracks.items.slice(0, 25)) {
      const video = await searchYouTube(`${t.name} ${al.body.artists[0].name}`);
      if (video) songs.push({ title: `${t.name} - ${al.body.artists[0].name}`, url: video.url, duration: video.seconds, thumbnail: video.thumbnail });
    }
  }

  return songs;
}

async function playSong(guildId, song) {
  const state = getQueue(guildId);
  if (!state.connection) return;
  state.current = song;

  try {
    const stream = ytdl(song.url, {
      filter: 'audioonly',
      quality: 'highestaudio',
      highWaterMark: 1 << 25,
    });

    const resource = createAudioResource(stream, {
      inputType: StreamType.Arbitrary,
      inlineVolume: true,
    });
    resource.volume.setVolume(state.volume);
    state.player.play(resource);
  } catch (err) {
    console.error('Error reproduciendo:', err.message);
    if (state.songs.length > 0) {
      await playSong(guildId, state.songs.shift());
    }
  }
}

async function connectAfk(channel, guild) {
  const existing = afkConnections.get(guild.id);
  if (existing) {
    try { existing.destroy(); } catch (_) {}
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: true,
  });

  afkConnections.set(guild.id, connection);

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      setTimeout(() => connectAfk(channel, guild), 3000);
    }
  });

  connection.on(VoiceConnectionStatus.Destroyed, () => {
    afkConnections.delete(guild.id);
  });

  return connection;
}

function formatDuration(seconds) {
  if (!seconds) return 'Desconocido';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatBytes(bytes) {
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

client.once('ready', async () => {
  console.log(`Bot listo como ${client.user.tag}`);
  client.user.setPresence({
    activities: [{ name: '/play | /afk', type: ActivityType.Listening }],
    status: 'dnd',
  });
  await refreshSpotifyToken();
});

client.on('userUpdate', (oldUser, newUser) => {
  if (oldUser.avatar !== newUser.avatar) {
    if (!avatarHistory.has(newUser.id)) avatarHistory.set(newUser.id, []);
    const history = avatarHistory.get(newUser.id);
    history.push({ url: newUser.displayAvatarURL({ dynamic: true, size: 512 }), date: new Date() });
    if (history.length > 10) history.shift();
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const { commandName, guild, member, user } = interaction;

  try {
    switch (commandName) {

      case 'ping': {
        const sent = await interaction.reply({ content: 'Calculando...', fetchReply: true });
        await interaction.editReply(`Latencia: **${sent.createdTimestamp - interaction.createdTimestamp}ms** | WebSocket: **${Math.round(client.ws.ping)}ms**`);
        break;
      }

      case 'afk': {
        const channel = interaction.options.getChannel('canal');
        if (!channel || channel.type !== ChannelType.GuildVoice) {
          return interaction.reply({ content: 'Selecciona un canal de voz valido.', ephemeral: true });
        }
        await interaction.deferReply();
        await connectAfk(channel, guild);
        await interaction.editReply(`Conectado a **${channel.name}**. El bot se quedara ahi 24/7 aunque quede solo.`);
        break;
      }

      case 'afk-leave': {
        const conn = afkConnections.get(guild.id);
        if (!conn) return interaction.reply({ content: 'El bot no esta en modo AFK.', ephemeral: true });
        conn.destroy();
        await interaction.reply('Desconectado del canal AFK.');
        break;
      }

      case 'play': {
        let voiceChannel = member.voice?.channel;

        if (!voiceChannel) {
          const allChannels = guild.channels.cache.filter(c => c.type === ChannelType.GuildVoice);
          for (const [, ch] of allChannels) {
            const p = ch.permissionsFor(client.user);
            if (p.has(PermissionFlagsBits.Connect) && p.has(PermissionFlagsBits.Speak)) {
              voiceChannel = ch;
              break;
            }
          }
        }

        if (!voiceChannel) return interaction.reply({ content: 'No encontre ningun canal de voz al que pueda unirme.', ephemeral: true });

        const perms = voiceChannel.permissionsFor(client.user);
        if (!perms.has(PermissionFlagsBits.Connect) || !perms.has(PermissionFlagsBits.Speak)) {
          return interaction.reply({ content: 'No tengo permisos para unirme o hablar en ese canal.', ephemeral: true });
        }

        await interaction.deferReply();
        const input = interaction.options.getString('busqueda');
        const state = getQueue(guild.id);
        state.textChannel = interaction.channel;

        let songsToAdd = [];

        if (input.includes('spotify.com')) {
          songsToAdd = await resolveSpotify(input).catch(() => []);
          if (!songsToAdd.length) return interaction.editReply('No pude obtener canciones de Spotify. Verifica tus credenciales en el .env');
        } else if (input.includes('youtube.com') || input.includes('youtu.be')) {
          try {
            const info = await ytdl.getInfo(input);
            const d = info.videoDetails;
            songsToAdd.push({ title: d.title, url: input, duration: parseInt(d.lengthSeconds), thumbnail: d.thumbnails[0]?.url });
          } catch {
            return interaction.editReply('No pude obtener ese video de YouTube.');
          }
        } else {
          const video = await searchYouTube(input);
          if (!video) return interaction.editReply('No encontre resultados.');
          songsToAdd.push({ title: video.title, url: video.url, duration: video.seconds, thumbnail: video.thumbnail });
        }

        if (!songsToAdd.length) return interaction.editReply('No se encontraron canciones.');

        const needConnect = !state.connection || state.connection.state.status === VoiceConnectionStatus.Destroyed;

        if (needConnect) {
          const connection = joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: guild.id,
            adapterCreator: guild.voiceAdapterCreator,
            selfDeaf: true,
          });
          state.connection = connection;

          const player = createAudioPlayer();
          state.player = player;
          connection.subscribe(player);

          player.on(AudioPlayerStatus.Idle, async () => {
            if (state.loop && state.current) {
              await playSong(guild.id, state.current);
            } else if (state.songs.length > 0) {
              const next = state.songs.shift();
              await playSong(guild.id, next);
              const embed = new EmbedBuilder()
                .setColor(0x5865f2)
                .setTitle('Reproduciendo ahora')
                .setDescription(`[${next.title}](${next.url})`)
                .setThumbnail(next.thumbnail)
                .addFields({ name: 'Duracion', value: formatDuration(next.duration), inline: true }, { name: 'Cola', value: `${state.songs.length} restantes`, inline: true });
              state.textChannel?.send({ embeds: [embed] }).catch(() => {});
            } else {
              state.current = null;
            }
          });

          player.on('error', async (err) => {
            console.error('Player error:', err.message);
            if (state.songs.length > 0) await playSong(guild.id, state.songs.shift());
          });
        }

        for (const song of songsToAdd) state.songs.push(song);

        if (!state.current) {
          const next = state.songs.shift();
          await playSong(guild.id, next);
          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle('Reproduciendo ahora')
            .setDescription(`[${next.title}](${next.url})`)
            .setThumbnail(next.thumbnail)
            .addFields({ name: 'Duracion', value: formatDuration(next.duration), inline: true });
          await interaction.editReply({ embeds: [embed] });
        } else {
          if (songsToAdd.length === 1) {
            const embed = new EmbedBuilder()
              .setColor(0x5865f2)
              .setTitle('Agregado a la cola')
              .setDescription(`[${songsToAdd[0].title}](${songsToAdd[0].url})`)
              .setThumbnail(songsToAdd[0].thumbnail)
              .addFields({ name: 'Duracion', value: formatDuration(songsToAdd[0].duration), inline: true }, { name: 'Posicion', value: `#${state.songs.length}`, inline: true });
            await interaction.editReply({ embeds: [embed] });
          } else {
            await interaction.editReply(`Se agregaron **${songsToAdd.length} canciones** a la cola.`);
          }
        }
        break;
      }

      case 'skip': {
        const state = getQueue(guild.id);
        if (!state.player || !state.current) return interaction.reply({ content: 'No hay nada reproduciendose.', ephemeral: true });
        state.player.stop();
        await interaction.reply('Cancion saltada.');
        break;
      }

      case 'stop': {
        const state = getQueue(guild.id);
        if (!state.player) return interaction.reply({ content: 'No hay nada reproduciendose.', ephemeral: true });
        state.songs = [];
        state.current = null;
        state.loop = false;
        state.player.stop();
        if (state.connection) state.connection.destroy();
        queues.delete(guild.id);
        await interaction.reply('Musica detenida y cola limpiada.');
        break;
      }

      case 'pause': {
        const state = getQueue(guild.id);
        if (!state.player) return interaction.reply({ content: 'No hay nada reproduciendose.', ephemeral: true });
        state.player.pause();
        await interaction.reply('Reproduccion pausada.');
        break;
      }

      case 'resume': {
        const state = getQueue(guild.id);
        if (!state.player) return interaction.reply({ content: 'No hay nada en cola.', ephemeral: true });
        state.player.unpause();
        await interaction.reply('Reproduccion reanudada.');
        break;
      }

      case 'volume': {
        const level = interaction.options.getInteger('nivel');
        const state = getQueue(guild.id);
        state.volume = level / 100;
        if (state.player?.state?.resource?.volume) {
          state.player.state.resource.volume.setVolume(state.volume);
        }
        await interaction.reply(`Volumen ajustado a **${level}%**.`);
        break;
      }

      case 'loop': {
        const state = getQueue(guild.id);
        state.loop = !state.loop;
        await interaction.reply(`Loop ${state.loop ? 'activado' : 'desactivado'}.`);
        break;
      }

      case 'nowplaying': {
        const state = getQueue(guild.id);
        if (!state.current) return interaction.reply({ content: 'No hay nada reproduciendose.', ephemeral: true });
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle('Reproduciendo ahora')
          .setDescription(`[${state.current.title}](${state.current.url})`)
          .setThumbnail(state.current.thumbnail)
          .addFields(
            { name: 'Duracion', value: formatDuration(state.current.duration), inline: true },
            { name: 'Loop', value: state.loop ? 'Activado' : 'Desactivado', inline: true },
            { name: 'Volumen', value: `${Math.round(state.volume * 100)}%`, inline: true }
          );
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'queue': {
        const state = getQueue(guild.id);
        if (!state.current && !state.songs.length) {
          return interaction.reply({ content: 'La cola esta vacia.', ephemeral: true });
        }
        const lines = [];
        if (state.current) lines.push(`**Ahora:** [${state.current.title}](${state.current.url})`);
        state.songs.slice(0, 10).forEach((s, i) => lines.push(`**${i + 1}.** [${s.title}](${s.url}) - ${formatDuration(s.duration)}`));
        if (state.songs.length > 10) lines.push(`...y ${state.songs.length - 10} mas.`);
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Cola de reproduccion (${state.songs.length} canciones)`)
          .setDescription(lines.join('\n'));
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'serverinfo': {
        await interaction.deferReply();
        await guild.members.fetch();
        const owner = await guild.fetchOwner();
        const bots = guild.members.cache.filter(m => m.user.bot).size;
        const humans = guild.memberCount - bots;
        const ch = guild.channels.cache;
        const boostTier = ['Sin tier', 'Tier 1', 'Tier 2', 'Tier 3'];
        const verif = ['Ninguno', 'Bajo', 'Medio', 'Alto', 'Muy alto'];

        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(guild.name)
          .setThumbnail(guild.iconURL({ dynamic: true, size: 512 }))
          .setImage(guild.bannerURL({ size: 1024 }) || null)
          .addFields(
            { name: 'ID', value: guild.id, inline: true },
            { name: 'Propietario', value: owner.user.tag, inline: true },
            { name: 'Creado', value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true },
            { name: 'Miembros', value: `Total: **${guild.memberCount}**\nHumanos: **${humans}**\nBots: **${bots}**`, inline: true },
            { name: 'Canales', value: `Texto: **${ch.filter(c => c.type === ChannelType.GuildText).size}**\nVoz: **${ch.filter(c => c.type === ChannelType.GuildVoice).size}**\nCategorias: **${ch.filter(c => c.type === ChannelType.GuildCategory).size}**`, inline: true },
            { name: 'Extras', value: `Roles: **${guild.roles.cache.size}**\nEmojis: **${guild.emojis.cache.size}**\nStickers: **${guild.stickers.cache.size}**`, inline: true },
            { name: 'Boosts', value: `**${guild.premiumSubscriptionCount}** boosts\n${boostTier[guild.premiumTier] || 'Sin tier'}`, inline: true },
            { name: 'Verificacion', value: verif[guild.verificationLevel] || 'Desconocido', inline: true },
            { name: 'Descripcion', value: guild.description || 'Sin descripcion' }
          )
          .setFooter({ text: `Locale: ${guild.preferredLocale}` });

        await interaction.editReply({ embeds: [embed] });
        break;
      }

      case 'avatar': {
        const target = interaction.options.getUser('usuario') || user;
        const targetMember = guild.members.cache.get(target.id);
        const serverAvatar = targetMember?.displayAvatarURL({ dynamic: true, size: 512 });
        const globalAvatar = target.displayAvatarURL({ dynamic: true, size: 512 });

        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Avatar de ${target.username}`)
          .setImage(serverAvatar || globalAvatar);

        if (serverAvatar && serverAvatar !== globalAvatar) {
          embed.setDescription(`[Avatar global](${globalAvatar}) | [Avatar del servidor](${serverAvatar})`);
        } else {
          embed.setDescription(`[Descargar](${globalAvatar})`);
        }

        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'avatar-history': {
        const target = interaction.options.getUser('usuario') || user;
        const history = avatarHistory.get(target.id);

        if (!history || !history.length) {
          return interaction.reply({
            content: `No hay historial guardado para **${target.username}**. El bot registra cambios de avatar desde que esta activo.`,
            ephemeral: true,
          });
        }

        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Historial de avatares de ${target.username}`)
          .setDescription(history.slice().reverse().map((e, i) => `**${i + 1}.** [Ver](<${e.url}>) - <t:${Math.floor(e.date.getTime() / 1000)}:R>`).join('\n'))
          .setThumbnail(history[history.length - 1].url)
          .setFooter({ text: `${history.length} avatares registrados (max 10)` });

        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'steal-emoji': {
        if (!member.permissions.has(PermissionFlagsBits.ManageEmojisAndStickers)) {
          return interaction.reply({ content: 'Necesitas el permiso de Gestionar Emojis.', ephemeral: true });
        }

        const emojiInput = interaction.options.getString('emoji');
        const customName = interaction.options.getString('nombre');
        const match = emojiInput.match(/<?(a)?:?(\w+):(\d+)>?/);

        if (!match) {
          return interaction.reply({ content: 'No pude detectar un emoji personalizado de Discord. Pega el emoji directamente en el campo.', ephemeral: true });
        }

        const animated = !!match[1];
        const emojiName = customName || match[2];
        const emojiId = match[3];
        const url = `https://cdn.discordapp.com/emojis/${emojiId}.${animated ? 'gif' : 'png'}?size=128`;

        await interaction.deferReply();

        try {
          const newEmoji = await guild.emojis.create({ attachment: url, name: emojiName });
          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle('Emoji agregado')
            .setDescription(`<${animated ? 'a' : ''}:${newEmoji.name}:${newEmoji.id}> **:${newEmoji.name}:**`)
            .setThumbnail(url)
            .addFields(
              { name: 'Nombre', value: newEmoji.name, inline: true },
              { name: 'ID', value: newEmoji.id, inline: true },
              { name: 'Animado', value: animated ? 'Si' : 'No', inline: true }
            );
          await interaction.editReply({ embeds: [embed] });
        } catch (err) {
          await interaction.editReply(`No pude agregar el emoji: ${err.message}`);
        }
        break;
      }

      case 'emojis': {
        const emojis = guild.emojis.cache;
        if (!emojis.size) return interaction.reply({ content: 'Este servidor no tiene emojis.', ephemeral: true });

        const normal = emojis.filter(e => !e.animated);
        const animated = emojis.filter(e => e.animated);
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Emojis de ${guild.name}`)
          .addFields(
            { name: `Estaticos (${normal.size})`, value: normal.map(e => `${e}`).join(' ').slice(0, 1024) || 'Ninguno' },
            { name: `Animados (${animated.size})`, value: animated.map(e => `${e}`).join(' ').slice(0, 1024) || 'Ninguno' }
          );
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'userinfo': {
        const target = interaction.options.getUser('usuario') || user;
        const targetMember = guild.members.cache.get(target.id) || await guild.members.fetch(target.id).catch(() => null);
        const roles = targetMember?.roles.cache.filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position).map(r => `${r}`).slice(0, 10) || [];
        const flags = target.flags?.toArray() || [];
        const badgeMap = { Staff: 'Staff', Partner: 'Partner', PremiumEarlySupporter: 'Early Supporter', ActiveDeveloper: 'Developer', VerifiedBotDeveloper: 'Dev Verificado', BugHunterLevel1: 'Bug Hunter', BugHunterLevel2: 'Bug Hunter Gold' };
        const badges = flags.map(f => badgeMap[f]).filter(Boolean);

        const embed = new EmbedBuilder()
          .setColor(targetMember?.displayHexColor || 0x5865f2)
          .setTitle(target.username)
          .setThumbnail(target.displayAvatarURL({ dynamic: true, size: 256 }))
          .addFields(
            { name: 'ID', value: target.id, inline: true },
            { name: 'Tag', value: target.tag, inline: true },
            { name: 'Bot', value: target.bot ? 'Si' : 'No', inline: true },
            { name: 'Cuenta creada', value: `<t:${Math.floor(target.createdTimestamp / 1000)}:D>`, inline: true },
            { name: 'Se unio', value: targetMember ? `<t:${Math.floor(targetMember.joinedTimestamp / 1000)}:D>` : 'No esta en el servidor', inline: true },
            { name: 'Booster', value: targetMember?.premiumSince ? `<t:${Math.floor(targetMember.premiumSinceTimestamp / 1000)}:D>` : 'No', inline: true },
          );
        if (roles.length) embed.addFields({ name: `Roles (${targetMember?.roles.cache.size - 1 || 0})`, value: roles.join(' ') });
        if (badges.length) embed.addFields({ name: 'Badges', value: badges.join(', ') });
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'roleinfo': {
        const role = interaction.options.getRole('rol');
        const members = guild.members.cache.filter(m => m.roles.cache.has(role.id)).size;
        const perms = role.permissions.toArray().map(p => p.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase())).slice(0, 8);

        const embed = new EmbedBuilder()
          .setColor(role.color || 0x5865f2)
          .setTitle(`Rol: ${role.name}`)
          .addFields(
            { name: 'ID', value: role.id, inline: true },
            { name: 'Color', value: role.hexColor, inline: true },
            { name: 'Posicion', value: `#${role.position}`, inline: true },
            { name: 'Mencionable', value: role.mentionable ? 'Si' : 'No', inline: true },
            { name: 'Separado', value: role.hoist ? 'Si' : 'No', inline: true },
            { name: 'Miembros', value: `**${members}**`, inline: true },
            { name: 'Creado', value: `<t:${Math.floor(role.createdTimestamp / 1000)}:D>`, inline: true },
            { name: 'Permisos', value: perms.length ? perms.join(', ') : 'Ninguno' }
          );
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'banner': {
        const targetUser = interaction.options.getUser('usuario');

        if (targetUser) {
          const fetched = await client.users.fetch(targetUser.id, { force: true });
          const banner = fetched.bannerURL({ dynamic: true, size: 1024 });
          if (!banner) return interaction.reply({ content: `${targetUser.username} no tiene banner.`, ephemeral: true });
          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(`Banner de ${targetUser.username}`)
            .setImage(banner)
            .setDescription(`[Descargar](${banner})`);
          await interaction.reply({ embeds: [embed] });
        } else {
          const banner = guild.bannerURL({ size: 1024 });
          if (!banner) return interaction.reply({ content: 'Este servidor no tiene banner.', ephemeral: true });
          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(`Banner de ${guild.name}`)
            .setImage(banner)
            .setDescription(`[Descargar](${banner})`);
          await interaction.reply({ embeds: [embed] });
        }
        break;
      }

      case 'botinfo': {
        const uptime = process.uptime();
        const d = Math.floor(uptime / 86400);
        const h = Math.floor((uptime % 86400) / 3600);
        const m = Math.floor((uptime % 3600) / 60);
        const s = Math.floor(uptime % 60);
        const mem = process.memoryUsage();

        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(client.user.username)
          .setThumbnail(client.user.displayAvatarURL({ dynamic: true, size: 256 }))
          .addFields(
            { name: 'ID', value: client.user.id, inline: true },
            { name: 'Servidores', value: `**${client.guilds.cache.size}**`, inline: true },
            { name: 'Usuarios', value: `**${client.users.cache.size}**`, inline: true },
            { name: 'Uptime', value: `${d}d ${h}h ${m}m ${s}s`, inline: true },
            { name: 'Latencia WS', value: `**${Math.round(client.ws.ping)}ms**`, inline: true },
            { name: 'Memoria', value: formatBytes(mem.rss), inline: true },
            { name: 'Node.js', value: process.version, inline: true },
            { name: 'Discord.js', value: require('discord.js').version, inline: true },
          )
          .setFooter({ text: 'Bot by Souly' });
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'poll': {
        const question = interaction.options.getString('pregunta');
        const optionsRaw = interaction.options.getString('opciones');
        const numbers = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

        if (optionsRaw) {
          const options = optionsRaw.split('|').map(o => o.trim()).filter(Boolean).slice(0, 10);
          if (options.length < 2) return interaction.reply({ content: 'Necesitas al menos 2 opciones separadas por |', ephemeral: true });

          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(question)
            .setDescription(options.map((opt, i) => `${numbers[i]} ${opt}`).join('\n\n'))
            .setFooter({ text: `Encuesta por ${user.username}` })
            .setTimestamp();

          const msg = await interaction.reply({ embeds: [embed], fetchReply: true });
          for (let i = 0; i < options.length; i++) await msg.react(numbers[i]);
        } else {
          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(question)
            .setFooter({ text: `Encuesta por ${user.username}` })
            .setTimestamp();

          const msg = await interaction.reply({ embeds: [embed], fetchReply: true });
          await msg.react('👍');
          await msg.react('👎');
        }
        break;
      }

      case 'membercount': {
        await guild.members.fetch();
        const bots = guild.members.cache.filter(m => m.user.bot).size;
        const boosters = guild.members.cache.filter(m => m.premiumSince).size;
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Miembros de ${guild.name}`)
          .addFields(
            { name: 'Total', value: `**${guild.memberCount}**`, inline: true },
            { name: 'Humanos', value: `**${guild.memberCount - bots}**`, inline: true },
            { name: 'Bots', value: `**${bots}**`, inline: true },
            { name: 'Boosters', value: `**${boosters}**`, inline: true }
          )
          .setThumbnail(guild.iconURL({ dynamic: true }));
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'boosters': {
        const boosters = guild.members.cache.filter(m => m.premiumSince).sort((a, b) => a.premiumSinceTimestamp - b.premiumSinceTimestamp);
        if (!boosters.size) return interaction.reply({ content: 'Este servidor no tiene boosters.', ephemeral: true });
        const embed = new EmbedBuilder()
          .setColor(0xff73fa)
          .setTitle(`Boosters de ${guild.name} (${boosters.size})`)
          .setDescription(boosters.map(m => `${m.user.username} - desde <t:${Math.floor(m.premiumSinceTimestamp / 1000)}:D>`).slice(0, 20).join('\n'))
          .setFooter({ text: `Tier ${guild.premiumTier} - ${guild.premiumSubscriptionCount} boosts totales` });
        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'invites': {
        if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) {
          return interaction.reply({ content: 'Necesitas el permiso de Gestionar Servidor.', ephemeral: true });
        }
        await interaction.deferReply();
        const invites = await guild.invites.fetch();
        if (!invites.size) return interaction.editReply('No hay invitaciones activas.');
        const sorted = invites.sort((a, b) => b.uses - a.uses);
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Invitaciones de ${guild.name}`)
          .setDescription(sorted.map(i => `**${i.code}** - ${i.inviter?.username || '?'} - **${i.uses}** usos - ${i.channel}`).slice(0, 15).join('\n'))
          .setFooter({ text: `${invites.size} invitaciones totales` });
        await interaction.editReply({ embeds: [embed] });
        break;
      }

      case 'whois': {
        if (user.id !== '1288704334925926545') {
          return interaction.reply({ content: 'No tienes permiso para usar este comando.', ephemeral: true });
        }

        const target = interaction.options.getUser('usuario');
        const targetMember = guild.members.cache.get(target.id) || await guild.members.fetch(target.id).catch(() => null);
        const fetched = await client.users.fetch(target.id, { force: true });

        const roles = targetMember?.roles.cache
          .filter(r => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map(r => r.name)
          .slice(0, 15) || [];

        const flags = fetched.flags?.toArray() || [];
        const badgeMap = {
          Staff: 'Staff de Discord', Partner: 'Partner', PremiumEarlySupporter: 'Early Supporter',
          ActiveDeveloper: 'Developer Activo', VerifiedBotDeveloper: 'Dev Verificado',
          BugHunterLevel1: 'Bug Hunter', BugHunterLevel2: 'Bug Hunter Gold',
          HypeSquadOnlineHouse1: 'HypeSquad Bravery', HypeSquadOnlineHouse2: 'HypeSquad Brilliance',
          HypeSquadOnlineHouse3: 'HypeSquad Balance',
        };
        const badges = flags.map(f => badgeMap[f]).filter(Boolean);

        const devices = targetMember?.presence?.clientStatus
          ? Object.entries(targetMember.presence.clientStatus).map(([k, v]) => `${k}: ${v}`).join(', ')
          : 'Offline / No disponible';

        const activity = targetMember?.presence?.activities?.[0];
        let activityText = 'Ninguna';
        if (activity) {
          activityText = `${activity.type === 0 ? 'Jugando' : activity.type === 1 ? 'Streaming' : activity.type === 2 ? 'Escuchando' : activity.type === 3 ? 'Viendo' : 'Actividad'}: ${activity.name}`;
          if (activity.details) activityText += ` - ${activity.details}`;
          if (activity.state) activityText += ` (${activity.state})`;
        }

        const mutualGuilds = client.guilds.cache.filter(g => g.members.cache.has(target.id));

        const embed = new EmbedBuilder()
          .setColor(targetMember?.displayHexColor || 0x5865f2)
          .setTitle(`Datos completos de ${target.username}`)
          .setThumbnail(target.displayAvatarURL({ dynamic: true, size: 512 }))
          .setImage(fetched.bannerURL({ dynamic: true, size: 1024 }) || null)
          .addFields(
            { name: 'ID', value: target.id, inline: true },
            { name: 'Tag', value: target.tag, inline: true },
            { name: 'Bot', value: target.bot ? 'Si' : 'No', inline: true },
            { name: 'Cuenta creada', value: `<t:${Math.floor(target.createdTimestamp / 1000)}:F>`, inline: true },
            { name: 'Se unio al servidor', value: targetMember ? `<t:${Math.floor(targetMember.joinedTimestamp / 1000)}:F>` : 'No esta en el servidor', inline: true },
            { name: 'Booster desde', value: targetMember?.premiumSince ? `<t:${Math.floor(targetMember.premiumSinceTimestamp / 1000)}:F>` : 'No boostea', inline: true },
            { name: 'Apodo en servidor', value: targetMember?.nickname || 'Sin apodo', inline: true },
            { name: 'Estado', value: targetMember?.presence?.status || 'offline', inline: true },
            { name: 'Dispositivos activos', value: devices, inline: true },
            { name: 'Actividad', value: activityText },
            { name: `Roles en este servidor (${roles.length})`, value: roles.length ? roles.join(', ') : 'Ninguno' },
            { name: 'Badges', value: badges.length ? badges.join(', ') : 'Ninguno', inline: true },
            { name: 'Servidores en comun', value: `**${mutualGuilds.size}**`, inline: true },
            { name: 'Avatar URL', value: `[Global](${target.displayAvatarURL({ dynamic: true, size: 512 })})${targetMember?.displayAvatarURL({ dynamic: true, size: 512 }) !== target.displayAvatarURL({ dynamic: true, size: 512 }) ? ` | [Servidor](${targetMember?.displayAvatarURL({ dynamic: true, size: 512 })})` : ''}` },
          )
          .setFooter({ text: `Solicitado por ${user.username}` })
          .setTimestamp();

        await interaction.reply({ embeds: [embed], ephemeral: true });
        break;
      }

      case 'translate': {
        await interaction.deferReply();
        const texto = interaction.options.getString('texto');
        const targetLang = interaction.options.getString('idioma') || 'es';

        try {
          const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(texto)}`;
          const res = await fetch(url);
          const data = await res.json();

          const translated = data[0].map(s => s[0]).join('');
          const sourceLang = data[2];

          const langNames = {
            es: 'Espanol', en: 'Ingles', fr: 'Frances', pt: 'Portugues',
            de: 'Aleman', it: 'Italiano', ja: 'Japones', ko: 'Coreano',
            zh: 'Chino', ru: 'Ruso', ar: 'Arabe', nl: 'Holandes',
          };

          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle('Traduccion')
            .addFields(
              { name: `Original (${langNames[sourceLang] || sourceLang})`, value: texto.slice(0, 1024) },
              { name: `Traducido (${langNames[targetLang] || targetLang})`, value: translated.slice(0, 1024) },
            )
            .setFooter({ text: 'Traducido con Google Translate' });

          await interaction.editReply({ embeds: [embed] });
        } catch (err) {
          await interaction.editReply('Error al traducir: ' + err.message);
        }
        break;
      }


      case 'lyrics': {
        await interaction.deferReply();
        const query = interaction.options.getString('cancion');
        const state = getQueue(guild.id);

        let searchQuery = query;
        if (!searchQuery) {
          if (!state.current) return interaction.editReply('No hay ninguna cancion reproduciendose y no especificaste una cancion.');
          searchQuery = state.current.title;
        }

        try {
          const searchUrl = `https://api.genius.com/search?q=${encodeURIComponent(searchQuery)}`;
          const searchRes = await fetch(searchUrl, {
            headers: { Authorization: `Bearer ${process.env.GENIUS_TOKEN}` },
          });
          const searchData = await searchRes.json();
          const hit = searchData.response?.hits?.[0]?.result;

          if (!hit) return interaction.editReply(`No encontre letra para **${searchQuery}**.`);

          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(hit.full_title)
            .setThumbnail(hit.song_art_image_thumbnail_url)
            .setDescription(`No es posible mostrar la letra completa aqui, pero puedes verla en:\n\n**[Ver letra completa en Genius](${hit.url})**`)
            .addFields(
              { name: 'Artista', value: hit.primary_artist?.name || 'Desconocido', inline: true },
              { name: 'Titulo', value: hit.title, inline: true },
            )
            .setFooter({ text: 'Letras por Genius' });

          await interaction.editReply({ embeds: [embed] });
        } catch (err) {
          await interaction.editReply('Error al buscar la letra: ' + err.message);
        }
        break;
      }

      case 'google': {
        await interaction.deferReply();
        const query = interaction.options.getString('busqueda');

        try {
          const url = `https://www.googleapis.com/customsearch/v1?key=${process.env.GOOGLE_API_KEY}&cx=${process.env.GOOGLE_SEARCH_ENGINE_ID}&q=${encodeURIComponent(query)}&num=5`;
          const res = await fetch(url);
          const data = await res.json();

          if (!data.items || data.items.length === 0) {
            return interaction.editReply(`No encontre resultados para **${query}**.`);
          }

          const results = data.items.slice(0, 5).map((item, i) =>
            `**${i + 1}.** [${item.title}](${item.link})\n${item.snippet?.slice(0, 100) || ''}...`
          ).join('\n\n');

          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(`Resultados para: ${query}`)
            .setDescription(results)
            .setFooter({ text: 'Resultados de Google Custom Search' })
            .setTimestamp();

          await interaction.editReply({ embeds: [embed] });
        } catch (err) {
          await interaction.editReply('Error al buscar: ' + err.message);
        }
        break;
      }

      case 'purge': {
        if (!member.permissions.has(PermissionFlagsBits.ManageMessages)) {
          return interaction.reply({ content: 'Necesitas el permiso de Gestionar Mensajes.', ephemeral: true });
        }
        const cantidad = interaction.options.getInteger('cantidad');
        await interaction.deferReply({ ephemeral: true });
        try {
          const deleted = await interaction.channel.bulkDelete(cantidad, true);
          await interaction.editReply(`Se borraron **${deleted.size}** mensajes.`);
        } catch (err) {
          await interaction.editReply('No pude borrar los mensajes. Los mensajes de mas de 14 dias no se pueden borrar en masa.');
        }
        break;
      }

      case 'channelinfo': {
        const channel = interaction.channel;
        const typeNames = { 0: 'Texto', 2: 'Voz', 4: 'Categoria', 5: 'Anuncios', 13: 'Stage', 15: 'Foro' };
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`#${channel.name}`)
          .addFields(
            { name: 'ID', value: channel.id, inline: true },
            { name: 'Tipo', value: typeNames[channel.type] || 'Otro', inline: true },
            { name: 'Creado', value: `<t:${Math.floor(channel.createdTimestamp / 1000)}:D>`, inline: true },
            { name: 'Categoria', value: channel.parent?.name || 'Sin categoria', inline: true },
            { name: 'NSFW', value: channel.nsfw ? 'Si' : 'No', inline: true },
            { name: 'Posicion', value: `#${channel.position}`, inline: true },
          );
        if (channel.topic) embed.addFields({ name: 'Descripcion', value: channel.topic });
        if (channel.rateLimitPerUser) embed.addFields({ name: 'Slowmode', value: `${channel.rateLimitPerUser}s`, inline: true });
        await interaction.reply({ embeds: [embed] });
        break;
      }

      default:
        await interaction.reply({ content: 'Comando desconocido.', ephemeral: true });
    }
  } catch (err) {
    console.error(`Error en /${commandName}:`, err);
    const msg = `Error ejecutando el comando: ${err.message}`;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(msg).catch(() => {});
    } else {
      await interaction.reply({ content: msg, ephemeral: true }).catch(() => {});
    }
  }
});

client.login(process.env.DISCORD_TOKEN);
