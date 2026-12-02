import {
    ActionRowBuilder,
    ChannelType,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import { getGuildConfig, setGuildConfig } from '../../services/config/guildConfig.js';
import {
    MAX_DESIGNS,
    bannerFromAttachment,
    bannerFromUrl,
    buildPanelPayload,
    getPanelConfig,
    parseEmoji,
    publishPanel,
    refreshPanel,
    updatePanelConfig,
} from '../../services/ticketPanel.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { successEmbed, errorEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';

const DESIGN_CHANNEL_TYPES = [
    ChannelType.GuildText,
    ChannelType.GuildForum,
    ChannelType.GuildAnnouncement,
    ChannelType.GuildMedia,
];

const ephemeral = { flags: MessageFlags.Ephemeral };

function textInput({ id, label, style = TextInputStyle.Short, value, max, required = true, placeholder }) {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required);
    if (max) input.setMaxLength(max);
    if (placeholder) input.setPlaceholder(placeholder);
    if (value) input.setValue(String(value).slice(0, max || 4000));
    return new ActionRowBuilder().addComponents(input);
}

/** Shows a form, waits for it, and returns the submitted interaction (or null on timeout). */
async function askWithModal(interaction, { id, title, inputs }) {
    const modal = new ModalBuilder().setCustomId(`${id}_${interaction.user.id}`).setTitle(title).addComponents(...inputs);
    await interaction.showModal(modal);
    return interaction
        .awaitModalSubmit({
            filter: (i) => i.customId === `${id}_${interaction.user.id}` && i.user.id === interaction.user.id,
            time: 5 * 60_000,
        })
        .catch(() => null);
}

async function done(interaction, title, message, client) {
    const refreshed = await refreshPanel(client, interaction.guild);
    const note = refreshed ? '\nThe live panel was updated.' : '\nNo panel is posted yet. Run `/ticketpanel setup` to send it.';
    await interaction.reply({ embeds: [successEmbed(title, `${message}${note}`)], ...ephemeral });
}

export default {
    data: new SlashCommandBuilder()
        .setName('ticketpanel')
        .setDescription('Set up and customize the Order Here ticket panel.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .setDMPermission(false)
        .addSubcommand((s) =>
            s
                .setName('setup')
                .setDescription('Send (or update) the ticket panel and set the ticket system options.')
                .addChannelOption((o) =>
                    o.setName('channel').setDescription('Where the panel is posted.').addChannelTypes(ChannelType.GuildText).setRequired(true),
                )
                .addChannelOption((o) =>
                    o.setName('category').setDescription('Category where new tickets are created.').addChannelTypes(ChannelType.GuildCategory),
                )
                .addChannelOption((o) =>
                    o.setName('closed_category').setDescription('Category where closed tickets are moved.').addChannelTypes(ChannelType.GuildCategory),
                )
                .addRoleOption((o) => o.setName('staff_role').setDescription('Role that can see and manage tickets.'))
                .addIntegerOption((o) =>
                    o.setName('max_tickets_per_user').setDescription('Open tickets allowed per member (default 3).').setMinValue(1).setMaxValue(10),
                )
                .addBooleanOption((o) => o.setName('dm_on_close').setDescription('DM the member when their ticket closes.'))
                .addAttachmentOption((o) => o.setName('top_banner').setDescription('Banner shown at the top of the panel.'))
                .addAttachmentOption((o) => o.setName('bottom_banner').setDescription('Banner shown at the bottom of the panel.')),
        )
        .addSubcommand((s) => s.setName('content').setDescription('Edit the title, description and "What We Offer" header.'))
        .addSubcommand((s) =>
            s
                .setName('services')
                .setDescription('Edit the three service columns (one item per line).')
                .addStringOption((o) =>
                    o
                        .setName('layout')
                        .setDescription('columns = 3 side by side, list = one bullet list (better on small phones).')
                        .addChoices({ name: '3 columns', value: 'columns' }, { name: 'One bullet list', value: 'list' }),
                ),
        )
        .addSubcommand((s) => s.setName('terms').setDescription('Edit the Terms of Service message.'))
        .addSubcommand((s) =>
            s
                .setName('banner')
                .setDescription('Set or remove the top or bottom banner.')
                .addStringOption((o) =>
                    o
                        .setName('position')
                        .setDescription('Which banner.')
                        .setRequired(true)
                        .addChoices({ name: 'Top', value: 'top' }, { name: 'Bottom', value: 'bottom' }),
                )
                .addAttachmentOption((o) => o.setName('image').setDescription('Upload the banner image (saved permanently).'))
                .addStringOption((o) => o.setName('url').setDescription('Or use an image link.'))
                .addBooleanOption((o) => o.setName('remove').setDescription('Remove this banner.')),
        )
        .addSubcommand((s) =>
            s
                .setName('buttons')
                .setDescription('Change button names, emojis, dropdown name and behavior.')
                .addStringOption((o) => o.setName('order_label').setDescription('Green button text.').setMaxLength(80))
                .addStringOption((o) => o.setName('order_emoji').setDescription('Green button emoji, e.g. <:cart2:1576810038201286656>'))
                .addStringOption((o) => o.setName('tos_label').setDescription('Terms button text.').setMaxLength(80))
                .addStringOption((o) => o.setName('tos_emoji').setDescription('Terms button emoji. Use "none" to remove.'))
                .addStringOption((o) => o.setName('dropdown_name').setDescription('Dropdown placeholder, e.g. Premade Designs.').setMaxLength(100))
                .addStringOption((o) => o.setName('color').setDescription('Side-bar color as hex, e.g. #FEDE00'))
                .addBooleanOption((o) => o.setName('ask_reason').setDescription('Ask a question form before opening the ticket (default: off).')),
        )
        .addSubcommand((s) =>
            s
                .setName('design-add')
                .setDescription('Add a choice to the Premade Designs dropdown.')
                .addStringOption((o) => o.setName('label').setDescription('Choice name.').setRequired(true).setMaxLength(100))
                .addChannelOption((o) =>
                    o.setName('channel').setDescription('Channel it leads to.').addChannelTypes(...DESIGN_CHANNEL_TYPES).setRequired(true),
                )
                .addStringOption((o) => o.setName('description').setDescription('Small text under the name.').setMaxLength(100))
                .addStringOption((o) => o.setName('emoji').setDescription('Emoji for the choice.')),
        )
        .addSubcommand((s) =>
            s
                .setName('design-remove')
                .setDescription('Remove a choice from the Premade Designs dropdown.')
                .addIntegerOption((o) => o.setName('number').setDescription('Number from /ticketpanel design-list.').setRequired(true).setMinValue(1)),
        )
        .addSubcommand((s) => s.setName('design-list').setDescription('Show the Premade Designs choices.'))
        .addSubcommand((s) => s.setName('preview').setDescription('Preview the panel privately (only you see it).'))
        .addSubcommand((s) => s.setName('refresh').setDescription('Re-draw the live panel.')),
    category: 'ticket',

    async execute(interaction, config, client) {
        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guildId;

        try {
            // ---------------- forms (these must answer with a modal, so no defer first) ----------------
            if (sub === 'content') {
                const cfg = await getPanelConfig(guildId);
                const submitted = await askWithModal(interaction, {
                    id: 'tp_content',
                    title: 'Edit panel text',
                    inputs: [
                        textInput({ id: 'title', label: 'Title', value: cfg.title, max: 80 }),
                        textInput({ id: 'emoji', label: 'Title emoji (leave empty for none)', value: cfg.titleEmoji, max: 80, required: false }),
                        textInput({ id: 'description', label: 'Description', style: TextInputStyle.Paragraph, value: cfg.description, max: 1500 }),
                        textInput({ id: 'header', label: 'Services header (empty = hide)', value: cfg.servicesHeader, max: 80, required: false }),
                    ],
                });
                if (!submitted) return;
                await updatePanelConfig(guildId, {
                    title: submitted.fields.getTextInputValue('title').trim(),
                    titleEmoji: submitted.fields.getTextInputValue('emoji').trim(),
                    description: submitted.fields.getTextInputValue('description').trim(),
                    servicesHeader: submitted.fields.getTextInputValue('header').trim(),
                });
                return done(submitted, 'Panel text updated', 'Title, description and header saved.', client);
            }

            if (sub === 'services') {
                const cfg = await getPanelConfig(guildId);
                const layout = interaction.options.getString('layout');
                const submitted = await askWithModal(interaction, {
                    id: 'tp_services',
                    title: 'Edit service columns',
                    inputs: [1, 2, 3].map((n) =>
                        textInput({
                            id: `col${n}`,
                            label: `Column ${n} (one item per line)`,
                            style: TextInputStyle.Paragraph,
                            value: (cfg.columns[n - 1] || []).join('\n'),
                            max: 800,
                            required: false,
                        }),
                    ),
                });
                if (!submitted) return;
                const columns = [1, 2, 3].map((n) =>
                    submitted.fields
                        .getTextInputValue(`col${n}`)
                        .split('\n')
                        .map((line) => line.replace(/^[-•*]\s*/, '').trim())
                        .filter(Boolean),
                );
                await updatePanelConfig(guildId, { columns, ...(layout ? { layout } : {}) });
                return done(submitted, 'Services updated', 'The service columns were saved.', client);
            }

            if (sub === 'terms') {
                const cfg = await getPanelConfig(guildId);
                const submitted = await askWithModal(interaction, {
                    id: 'tp_terms',
                    title: 'Edit Terms of Service',
                    inputs: [
                        textInput({ id: 'title', label: 'Title', value: cfg.tosTitle, max: 100 }),
                        textInput({ id: 'text', label: 'Terms text', style: TextInputStyle.Paragraph, value: cfg.tosText, max: 4000 }),
                    ],
                });
                if (!submitted) return;
                await updatePanelConfig(guildId, {
                    tosTitle: submitted.fields.getTextInputValue('title').trim(),
                    tosText: submitted.fields.getTextInputValue('text').trim(),
                });
                return submitted.reply({
                    embeds: [successEmbed('Terms updated', 'The Terms of Service message was saved. It shows the next time someone clicks the button.')],
                    ...ephemeral,
                });
            }

            if (sub === 'preview') {
                const cfg = await getPanelConfig(guildId);
                const payload = buildPanelPayload(cfg);
                return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
            }

            // ---------------- everything else answers privately ----------------
            const deferred = await InteractionHelper.safeDefer(interaction, ephemeral);
            if (!deferred) return;
            const reply = (embed) => InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
            const refreshNote = async () =>
                (await refreshPanel(client, interaction.guild)) ? '\nThe live panel was updated.' : '';

            if (sub === 'setup') {
                const channel = interaction.options.getChannel('channel');
                const category = interaction.options.getChannel('category');
                const closedCategory = interaction.options.getChannel('closed_category');
                const staffRole = interaction.options.getRole('staff_role');
                const maxTickets = interaction.options.getInteger('max_tickets_per_user');
                const dmOnClose = interaction.options.getBoolean('dm_on_close');
                const topFile = interaction.options.getAttachment('top_banner');
                const bottomFile = interaction.options.getAttachment('bottom_banner');

                const changes = {};
                if (topFile) changes.topBanner = await bannerFromAttachment(topFile);
                if (bottomFile) changes.bottomBanner = await bannerFromAttachment(bottomFile);
                if (Object.keys(changes).length) await updatePanelConfig(guildId, changes);

                // Only overwrite ticket settings that were actually given, so re-running setup is safe.
                const guildConfig = await getGuildConfig(client, guildId);
                if (category) guildConfig.ticketCategoryId = category.id;
                if (closedCategory) guildConfig.ticketClosedCategoryId = closedCategory.id;
                if (staffRole) guildConfig.ticketStaffRoleId = staffRole.id;
                if (maxTickets) guildConfig.maxTicketsPerUser = maxTickets;
                if (dmOnClose !== null) guildConfig.dmOnClose = dmOnClose;
                await setGuildConfig(client, guildId, guildConfig);

                const message = await publishPanel(client, interaction.guild, channel);
                return reply(
                    successEmbed(
                        'Ticket panel ready',
                        `The panel is live in ${channel}: ${message.url}\n\nCustomize it with \`/ticketpanel content\`, \`services\`, \`terms\`, \`banner\`, \`buttons\` and \`design-add\`.`,
                    ),
                );
            }

            if (sub === 'banner') {
                const position = interaction.options.getString('position');
                const file = interaction.options.getAttachment('image');
                const url = interaction.options.getString('url');
                const remove = interaction.options.getBoolean('remove');
                const key = position === 'top' ? 'topBanner' : 'bottomBanner';

                if (remove) {
                    await updatePanelConfig(guildId, { [key]: null });
                } else if (file) {
                    await updatePanelConfig(guildId, { [key]: await bannerFromAttachment(file) });
                } else if (url) {
                    await updatePanelConfig(guildId, { [key]: bannerFromUrl(url) });
                } else {
                    return reply(errorEmbed('Nothing to do', 'Upload an `image`, give a `url`, or set `remove` to true.'));
                }
                return reply(successEmbed('Banner updated', `The ${position} banner was ${remove ? 'removed' : 'saved'}.${await refreshNote()}`));
            }

            if (sub === 'buttons') {
                const o = interaction.options;
                const changes = {};
                const orderLabel = o.getString('order_label');
                const orderEmoji = o.getString('order_emoji');
                const tosLabel = o.getString('tos_label');
                const tosEmoji = o.getString('tos_emoji');
                const dropdown = o.getString('dropdown_name');
                const color = o.getString('color');
                const askReason = o.getBoolean('ask_reason');

                if (orderLabel) changes.orderLabel = orderLabel;
                if (orderEmoji) changes.orderEmoji = orderEmoji.toLowerCase() === 'none' ? '' : orderEmoji.trim();
                if (tosLabel) changes.tosLabel = tosLabel;
                if (tosEmoji) changes.tosEmoji = tosEmoji.toLowerCase() === 'none' ? '' : tosEmoji.trim();
                if (dropdown) changes.selectPlaceholder = dropdown;
                if (askReason !== null) changes.askReason = askReason;
                if (color) {
                    const hex = color.replace('#', '');
                    if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
                        return reply(errorEmbed('Invalid color', 'Use a 6-digit hex color like `#FEDE00`.'));
                    }
                    changes.accent = parseInt(hex, 16);
                }
                if (!Object.keys(changes).length) {
                    return reply(errorEmbed('Nothing to do', 'Give at least one option to change.'));
                }
                await updatePanelConfig(guildId, changes);
                return reply(successEmbed('Buttons updated', `Saved.${await refreshNote()}`));
            }

            if (sub === 'design-add') {
                const cfg = await getPanelConfig(guildId);
                if (cfg.designs.length >= MAX_DESIGNS) {
                    return reply(errorEmbed('Dropdown is full', `A dropdown can only hold ${MAX_DESIGNS} choices.`));
                }
                const channel = interaction.options.getChannel('channel');
                const emoji = interaction.options.getString('emoji');
                const design = {
                    id: `d${Date.now().toString(36)}`,
                    label: interaction.options.getString('label'),
                    description: interaction.options.getString('description') || '',
                    emoji: emoji && parseEmoji(emoji) ? emoji.trim() : '',
                    channelId: channel.id,
                };
                await updatePanelConfig(guildId, { designs: [...cfg.designs, design] });
                return reply(successEmbed('Choice added', `**${design.label}** now leads to ${channel}.${await refreshNote()}`));
            }

            if (sub === 'design-remove') {
                const cfg = await getPanelConfig(guildId);
                const index = interaction.options.getInteger('number') - 1;
                const removed = cfg.designs[index];
                if (!removed) {
                    return reply(errorEmbed('Not found', 'There is no choice with that number. Check `/ticketpanel design-list`.'));
                }
                await updatePanelConfig(guildId, { designs: cfg.designs.filter((_, i) => i !== index) });
                return reply(successEmbed('Choice removed', `**${removed.label}** was removed.${await refreshNote()}`));
            }

            if (sub === 'design-list') {
                const cfg = await getPanelConfig(guildId);
                const text = cfg.designs.length
                    ? cfg.designs.map((d, i) => `**${i + 1}.** ${d.emoji ? `${d.emoji} ` : ''}${d.label} → <#${d.channelId}>`).join('\n')
                    : 'No choices yet. Add one with `/ticketpanel design-add`. The dropdown stays hidden until there is at least one.';
                return reply(successEmbed('Premade Designs choices', text));
            }

            if (sub === 'refresh') {
                const ok = await refreshPanel(client, interaction.guild);
                return reply(ok ? successEmbed('Panel refreshed', 'The live panel was re-drawn.') : errorEmbed('No panel found', 'Run `/ticketpanel setup` first.'));
            }
        } catch (error) {
            logger.error('ticketpanel command failed', { sub, guildId, error: error.message, stack: error.stack });
            const embed = errorEmbed('Something went wrong', error.message || 'Please try again.');
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply({ embeds: [embed] }).catch(() => {});
            } else {
                await interaction.reply({ embeds: [embed], ...ephemeral }).catch(() => {});
            }
        }
    },
};
