// ticketPanel.js — the customizable "Order Here" ticket panel (Components V2).
// Everything on the panel is stored per server and edited with /ticketpanel commands.
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    EmbedBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    SeparatorBuilder,
    SeparatorSpacingSize,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    TextDisplayBuilder,
} from 'discord.js';
import { getFromDb, setInDb } from '../utils/database/wrapper.js';
import { getGuildConfig, setGuildConfig } from './config/guildConfig.js';
import { getTicketPanelStatus } from '../utils/panelStatus.js';
import { logger } from '../utils/logger.js';

// Custom IDs. ORDER_BUTTON_ID must stay "create_ticket" so the existing ticket system keeps working.
export const ORDER_BUTTON_ID = 'create_ticket';
export const TOS_BUTTON_ID = 'ticket_panel_tos';
export const DESIGNS_SELECT_ID = 'ticket_panel_designs';

export const MAX_DESIGNS = 25;

export const PANEL_DEFAULTS = {
    accent: 0xFEDE00,
    title: 'Order Here',
    titleEmoji: '<:cart2:1576810038201286656>',
    description: 'Welcome! We offer a variety of services to help bring your ideas to life.',
    servicesHeader: 'What We Offer :',
    columns: [
        ['Logo Design', 'Banner Design', 'Uniform Design', 'Vehicle Liveries'],
        ['Photography', 'Videography', 'Video Editing'],
        ['Discord Server Setup', 'Custom Discord Bot'],
    ],
    layout: 'columns', // 'columns' (3 side-by-side) or 'list' (one bullet list)
    orderLabel: 'Order here',
    orderEmoji: '<:cart2:1576810038201286656>',
    tosLabel: 'Terms of Service',
    tosEmoji: '📄',
    tosTitle: 'Terms of Service',
    tosText: 'By opening an order you agree to our terms.\n\nUse `/ticketpanel terms` to write your own Terms of Service.',
    selectPlaceholder: 'Premade Designs',
    designs: [], // { id, label, description, emoji, channelId }
    askReason: false, // true = show a "why are you opening this ticket" form before creating it
    topBanner: null, // { url } or { name, contentType, data(base64) }
    bottomBanner: null,
};

// ---------- storage ----------
const configKey = (guildId) => `temp:ticket_panel:${guildId}`;

export async function getPanelConfig(guildId) {
    const saved = (await getFromDb(configKey(guildId), null)) || {};
    return { ...PANEL_DEFAULTS, ...saved };
}

export async function savePanelConfig(guildId, config) {
    return setInDb(configKey(guildId), config);
}

export async function updatePanelConfig(guildId, changes) {
    const current = await getPanelConfig(guildId);
    const next = { ...current, ...changes };
    await savePanelConfig(guildId, next);
    return next;
}

// ---------- helpers ----------
export function parseEmoji(text) {
    if (!text) return null;
    const trimmed = String(text).trim();
    const custom = trimmed.match(/^<(a?):([\w]+):(\d+)>$/);
    if (custom) return { animated: custom[1] === 'a', name: custom[2], id: custom[3] };
    return { name: trimmed };
}

const MAX_BANNER_BYTES = 4 * 1024 * 1024;

/** Downloads an uploaded image and keeps it in the database so it never expires. */
export async function bannerFromAttachment(attachment) {
    if (!attachment.contentType?.startsWith('image/')) {
        throw new Error('That file is not an image.');
    }
    if (attachment.size > MAX_BANNER_BYTES) {
        throw new Error('That image is bigger than 4 MB. Please upload a smaller one.');
    }
    const response = await fetch(attachment.url);
    if (!response.ok) throw new Error('Could not download that image.');
    const buffer = Buffer.from(await response.arrayBuffer());
    const ext = (attachment.contentType.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0];
    return { name: `banner.${ext}`, contentType: attachment.contentType, data: buffer.toString('base64') };
}

export function bannerFromUrl(url) {
    if (!/^https?:\/\//i.test(url)) throw new Error('The link must start with http:// or https://');
    return { url };
}

function resolveBanner(banner, prefix) {
    if (!banner) return null;
    if (banner.url) return { url: banner.url, file: null };
    if (banner.data) {
        const name = `${prefix}-${banner.name || 'banner.png'}`;
        return {
            url: `attachment://${name}`,
            file: new AttachmentBuilder(Buffer.from(banner.data, 'base64'), { name }),
        };
    }
    return null;
}

function buildServicesText(config) {
    const columns = config.columns.map((col) => (Array.isArray(col) ? col : []));
    const header = config.servicesHeader ? `**${config.servicesHeader}**\n` : '';

    if (config.layout === 'list') {
        const items = columns.flat().map((item) => `- ${item}`);
        return items.length ? `${header}${items.join('\n')}` : '';
    }

    const rows = Math.max(0, ...columns.map((c) => c.length));
    if (!rows) return '';
    const widths = columns.map((c) => Math.max(0, ...c.map((item) => item.length + 2)));
    const lines = [];
    for (let r = 0; r < rows; r++) {
        const line = columns
            .map((c, i) => (c[r] ? `• ${c[r]}` : '').padEnd(widths[i] + 2, ' '))
            .join('')
            .trimEnd();
        lines.push(line);
    }
    return `${header}\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

// ---------- the panel ----------
export function buildPanelPayload(config) {
    const container = new ContainerBuilder().setAccentColor(config.accent);
    const files = [];

    const top = resolveBanner(config.topBanner, 'top');
    if (top) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(top.url)),
        );
        container.addSeparatorComponents(
            new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
        );
        if (top.file) files.push(top.file);
    }

    const heading = `## ${config.titleEmoji ? `${config.titleEmoji} ` : ''}${config.title}`;
    const text = [heading, config.description, buildServicesText(config)].filter(Boolean).join('\n\n');
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));

    // divider before the buttons
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );

    const orderButton = new ButtonBuilder()
        .setCustomId(ORDER_BUTTON_ID)
        .setLabel(config.orderLabel)
        .setStyle(ButtonStyle.Success);
    const orderEmoji = parseEmoji(config.orderEmoji);
    if (orderEmoji) orderButton.setEmoji(orderEmoji);

    const tosButton = new ButtonBuilder()
        .setCustomId(TOS_BUTTON_ID)
        .setLabel(config.tosLabel)
        .setStyle(ButtonStyle.Secondary);
    const tosEmoji = parseEmoji(config.tosEmoji);
    if (tosEmoji) tosButton.setEmoji(tosEmoji);

    container.addActionRowComponents(new ActionRowBuilder().addComponents(orderButton, tosButton));

    if (config.designs.length) {
        const select = new StringSelectMenuBuilder()
            .setCustomId(DESIGNS_SELECT_ID)
            .setPlaceholder(config.selectPlaceholder)
            .addOptions(
                config.designs.slice(0, MAX_DESIGNS).map((design) => {
                    const option = new StringSelectMenuOptionBuilder().setLabel(design.label).setValue(design.id);
                    if (design.description) option.setDescription(design.description);
                    const emoji = parseEmoji(design.emoji);
                    if (emoji) option.setEmoji(emoji);
                    return option;
                }),
            );
        container.addActionRowComponents(new ActionRowBuilder().addComponents(select));
    }

    const bottom = resolveBanner(config.bottomBanner, 'bottom');
    if (bottom) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bottom.url)),
        );
        if (bottom.file) files.push(bottom.file);
    }

    return { components: [container], files, flags: MessageFlags.IsComponentsV2 };
}

/**
 * Posts the panel in `channel`, or edits the existing one in place.
 * Remembers the panel in the guild config so the ticket dashboard can find it.
 */
export async function publishPanel(client, guild, channel) {
    const panelConfig = await getPanelConfig(guild.id);
    const guildConfig = await getGuildConfig(client, guild.id);
    const payload = buildPanelPayload(panelConfig);

    const status = guildConfig.ticketPanelChannelId
        ? await getTicketPanelStatus(client, guild, guildConfig).catch(() => null)
        : null;
    const existing = status?.exists ? status.message : null;

    let message;
    const canEdit =
        existing &&
        existing.channelId === channel.id &&
        existing.flags?.has(MessageFlags.IsComponentsV2);

    if (canEdit) {
        message = await existing.edit({ ...payload, attachments: [] });
    } else {
        message = await channel.send(payload);
        if (existing) await existing.delete().catch(() => {});
    }

    guildConfig.ticketPanelChannelId = channel.id;
    guildConfig.ticketPanelMessageId = message.id;
    await setGuildConfig(client, guild.id, guildConfig);
    return message;
}

/** Re-draws the live panel after a setting changed. Returns false if there is no panel yet. */
export async function refreshPanel(client, guild) {
    try {
        const guildConfig = await getGuildConfig(client, guild.id);
        if (!guildConfig.ticketPanelChannelId) return false;
        const channel = await guild.channels.fetch(guildConfig.ticketPanelChannelId).catch(() => null);
        if (!channel) return false;
        await publishPanel(client, guild, channel);
        return true;
    } catch (error) {
        logger.warn('Could not refresh the ticket panel', { guildId: guild.id, error: error.message });
        return false;
    }
}

// ---------- what members see when they click ----------
export async function handleTosButton(interaction) {
    const config = await getPanelConfig(interaction.guildId);
    const embed = new EmbedBuilder()
        .setTitle(config.tosTitle || 'Terms of Service')
        .setDescription(config.tosText)
        .setColor(config.accent);
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

export async function handleDesignsSelect(interaction) {
    const config = await getPanelConfig(interaction.guildId);
    const design = config.designs.find((d) => d.id === interaction.values[0]);

    if (!design) {
        return interaction.reply({
            content: 'That option is no longer available.',
            flags: MessageFlags.Ephemeral,
        });
    }

    const link = `https://discord.com/channels/${interaction.guildId}/${design.channelId}`;
    const embed = new EmbedBuilder()
        .setTitle(design.label)
        .setDescription(
            `${design.description ? `${design.description}\n\n` : ''}Head over to <#${design.channelId}> to browse.`,
        )
        .setColor(config.accent);

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Open channel').setStyle(ButtonStyle.Link).setURL(link),
    );

    await interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral });
}
