import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    AttachmentBuilder,
} from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { sanitizeInput } from '../../utils/validation.js';
import { cleanMultilineText } from '../../utils/multiline.js';
import { setSticky } from '../../services/stickyService.js';

// ---- Release template settings (edit these) ----
// Icon shown before "ERLCX:". Use your custom emoji, for example '<:erlcx:123456789012345678>'.
const ERLCX_EMOJI = '<:ERLCX:1571823935228612729>';
// Role pinged at the bottom when no role is chosen in the command. Leave '' for no default ping.
const DEFAULT_RELEASE_ROLE_ID = '';

const TEXT_CHANNEL_TYPES = [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
];

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** "Top1: 123; Top2: 456" (or just "123; 456") -> quoted lines like "> Top1: `123`". */
function formatCodes(input) {
    return String(input)
        .split(/[;\n]/)
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry, index) => {
            const match = entry.match(/^(.+?):\s*(.+)$/);
            const label = match ? oneLine(match[1]) : `Top${index + 1}`;
            const code = (match ? match[2] : entry).replace(/`/g, '').trim();
            return `> ${label}: \`${code}\``;
        })
        .join('\n');
}

function buildReleaseMessage({ title, madeBy, car, codes, description, link, roleId }) {
    const stamp = `<t:${Math.floor(Date.now() / 1000)}:s>`;
    const lines = [
        `**${title}**`,
        `*Made by: <@${madeBy}>*`,
        '',
        `**(${car})**`,
        formatCodes(codes),
        '',
        description,
    ];
    if (link) lines.push('', `${ERLCX_EMOJI} **ERLCX:** ${link}`);
    lines.push('', roleId ? `<@&${roleId}> ${stamp}` : stamp);
    return lines.join('\n');
}

function resolveTargetChannel(interaction) {
    const selected = interaction.options.getChannel('channel');
    if (selected) {
        return selected;
    }

    if (!interaction.channel || !TEXT_CHANNEL_TYPES.includes(interaction.channel.type)) {
        return null;
    }

    return interaction.channel;
}

export default {
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName('send')
        .setDescription('Send messages as the bot.')
        .addSubcommand((subcommand) =>
            subcommand
                .setName('message')
                .setDescription('Send a plain message as the bot.')
                .addStringOption((option) =>
                    option
                        .setName('message')
                        .setDescription('The message to send. Type \\n for a new line.')
                        .setRequired(true)
                        .setMaxLength(2000),
                )
                .addChannelOption((option) =>
                    option
                        .setName('channel')
                        .setDescription('Channel to send in (defaults to the current channel)')
                        .addChannelTypes(...TEXT_CHANNEL_TYPES)
                        .setRequired(false),
                )
                .addBooleanOption((option) =>
                    option
                        .setName('sticky')
                        .setDescription('Keep this message stuck to the bottom of the channel?')
                        .setRequired(false),
                )
                .addAttachmentOption((option) =>
                    option
                        .setName('image')
                        .setDescription('Image to send with the message (not for sticky messages)')
                        .setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('release')
                .setDescription('Send a livery / free release post using the release template.')
                .addStringOption((option) =>
                    option.setName('title').setDescription('Title, e.g. 🐝 Bumblebee').setRequired(true).setMaxLength(100),
                )
                .addStringOption((option) =>
                    option.setName('car').setDescription('Car name, e.g. Chevlon Amigo LZR 2011').setRequired(true).setMaxLength(100),
                )
                .addStringOption((option) =>
                    option
                        .setName('codes')
                        .setDescription('Codes, e.g. 85241765933499 or Top1: 123; Top2: 456')
                        .setRequired(true)
                        .setMaxLength(300),
                )
                .addStringOption((option) =>
                    option.setName('description').setDescription('Description. Type \\n for a new line.').setRequired(true).setMaxLength(1000),
                )
                .addStringOption((option) =>
                    option.setName('erlcx_link').setDescription('ERLCX link (leave empty to skip the line)').setRequired(false).setMaxLength(300),
                )
                .addUserOption((option) =>
                    option.setName('made_by').setDescription('Creator shown after "Made by" (defaults to you)').setRequired(false),
                )
                .addRoleOption((option) =>
                    option.setName('role').setDescription('Role to ping, e.g. Free Releases').setRequired(false),
                )
                .addChannelOption((option) =>
                    option
                        .setName('channel')
                        .setDescription('Channel to send in (defaults to the current channel)')
                        .addChannelTypes(...TEXT_CHANNEL_TYPES)
                        .setRequired(false),
                )
                .addAttachmentOption((option) =>
                    option.setName('image').setDescription('Image to send with the post').setRequired(false),
                ),
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .setDMPermission(false),
    category: 'Moderation',
    abuseProtection: { maxAttempts: 8, windowMs: 60_000 },

    async execute(interaction, _config, client) {
        const deferSuccess = await InteractionHelper.safeDefer(interaction, {
            flags: MessageFlags.Ephemeral,
        });
        if (!deferSuccess) {
            logger.warn('Send interaction defer failed', {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'send',
            });
            return;
        }

        const subcommand = interaction.options.getSubcommand();
        const isRelease = subcommand === 'release';
        const sticky = !isRelease && (interaction.options.getBoolean('sticky') ?? false);
        const image = interaction.options.getAttachment('image');
        let releaseRoleId = null;
        let message;

        if (isRelease) {
            const options = interaction.options;
            const link = options.getString('erlcx_link')?.trim();
            if (link && !/^https?:\/\/\S+$/i.test(link)) {
                return replyUserError(interaction, {
                    type: ErrorTypes.VALIDATION,
                    message: 'The ERLCX link must start with http:// or https://',
                });
            }
            releaseRoleId = options.getRole('role')?.id || DEFAULT_RELEASE_ROLE_ID || null;
            message = buildReleaseMessage({
                title: oneLine(options.getString('title')),
                madeBy: (options.getUser('made_by') ?? interaction.user).id,
                car: oneLine(options.getString('car')),
                codes: options.getString('codes'),
                description: cleanMultilineText(options.getString('description'), 1000, { typedNewlines: true }),
                link,
                roleId: releaseRoleId,
            });
            if (message.length > 2000) {
                return replyUserError(interaction, {
                    type: ErrorTypes.VALIDATION,
                    message: `The post is ${message.length} characters long. Discord allows 2000, so shorten the description.`,
                });
            }
        } else {
            const rawMessage = interaction.options.getString('message');
            message = cleanMultilineText(rawMessage, 2000, { typedNewlines: true });
        }

        if (image && !image.contentType?.startsWith('image/')) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'The file you attached is not an image.',
            });
        }
        if (image && sticky) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Images cannot be used with sticky messages. Turn sticky off or remove the image.',
            });
        }

        if (!message) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Message cannot be empty.',
            });
        }

        const channel = resolveTargetChannel(interaction);
        if (!channel) {
            return replyUserError(interaction, {
                type: ErrorTypes.VALIDATION,
                message: 'Choose a text channel or run this command in one.',
            });
        }

        const memberPermissions = channel.permissionsFor(interaction.member);
        const botPermissions = channel.permissionsFor(interaction.guild.members.me);

        if (!memberPermissions?.has(PermissionFlagsBits.SendMessages)) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `You do not have permission to send messages in ${channel}.`,
            });
        }

        if (!botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I do not have permission to send messages in ${channel}.`,
            });
        }

        if (image && !botPermissions.has(PermissionFlagsBits.AttachFiles)) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I need **Attach Files** in ${channel} to send an image there.`,
            });
        }

        if (sticky && !botPermissions.has(PermissionFlagsBits.EmbedLinks)) {
            return replyUserError(interaction, {
                type: ErrorTypes.PERMISSION,
                message: `I need **Embed Links** in ${channel} to post a sticky message there.`,
            });
        }

        let sentMessage;
        let viaWebhook = true;
        if (sticky) {
            const result = await setSticky(client, {
                channel,
                type: 'text',
                content: message,
                createdBy: interaction.user.id,
            });
            sentMessage = result.message;
            viaWebhook = result.viaWebhook;
        } else {
            const allowEveryone = memberPermissions.has(PermissionFlagsBits.MentionEveryone);
            const payload = {
                content: message,
                // A release post mentions its creator without pinging them, and pings only the chosen role.
                allowedMentions: isRelease
                    ? { users: [], roles: releaseRoleId ? [releaseRoleId] : [] }
                    : { parse: allowEveryone ? ['users', 'roles', 'everyone'] : ['users', 'roles'] },
            };
            if (image) payload.files = [new AttachmentBuilder(image.url, { name: image.name })];
            // Keep the ERLCX link as a plain link, without a big preview card.
            if (isRelease) payload.flags = MessageFlags.SuppressEmbeds;
            sentMessage = await channel.send(payload);
        }

        await logEvent({
            client,
            guild: interaction.guild,
            event: {
                action: sticky ? 'Sticky Message Set' : isRelease ? 'Release Post Sent' : 'Bot Message Sent',
                target: `${channel} (${channel.id})`,
                executor: `${interaction.user.tag} (${interaction.user.id})`,
                reason: message.length > 200
                    ? `${message.slice(0, 197)}...`
                    : message,
                metadata: {
                    channelId: channel.id,
                    messageId: sentMessage.id,
                    moderatorId: interaction.user.id,
                    messageLength: message.length,
                    sticky,
                    hasImage: Boolean(image),
                },
            },
        });

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [
                successEmbed(
                    sticky ? 'Message Sent & Stuck' : 'Message Sent',
                    sticky
                        ? `Posted in ${channel} and stuck to the bottom. [Jump to message](${sentMessage.url})\nUse \`/sticky remove\` to unstick it.${viaWebhook ? '' : '\n💡 Give me **Manage Webhooks** in that channel and the sticky will show as its own sender, separate from my other messages.'}`
                        : `Posted in ${channel}. [Jump to message](${sentMessage.url})`,
                ),
            ],
            flags: MessageFlags.Ephemeral,
        });
    },
};
