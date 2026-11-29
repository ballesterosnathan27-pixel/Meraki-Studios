
import {
    SlashCommandBuilder,
    MessageFlags,
} from 'discord.js';
import {
    DESIGNER_ROLE_ID,
    MAX_DESIGNERS,
    buildReviewMessage,
    ensureReviewTables,
    extractMentionIds,
    resolveDesignerInfo,
} from '../../../services/reviewService.js';

const STAR_CHOICES = [1, 2, 3, 4, 5].map(count => ({
    name: `${'⭐'.repeat(count)} ${count} star${count === 1 ? '' : 's'}`,
    value: count,
}));

// Members of the designer role are cached for a few minutes so the picker answers fast.
const MEMBER_REFRESH_MS = 10 * 60 * 1000;
const lastMemberRefresh = new Map();

async function getDesignerMembers(guild) {
    const role = guild.roles.cache.get(DESIGNER_ROLE_ID)
        ?? await guild.roles.fetch(DESIGNER_ROLE_ID).catch(() => null);
    if (!role) return [];

    const lastRefresh = lastMemberRefresh.get(guild.id) ?? 0;
    if (Date.now() - lastRefresh > MEMBER_REFRESH_MS) {
        lastMemberRefresh.set(guild.id, Date.now());
        const refresh = guild.members.fetch().catch(() => null);
        // Autocomplete must answer within 3 seconds, so never wait longer than ~2 seconds.
        await Promise.race([refresh, new Promise(resolve => setTimeout(resolve, 2000))]);
    }

    return [...role.members.values()];
}

function memberName(member) {
    return member.displayName ?? member.user?.globalName ?? member.user?.username ?? 'Unknown';
}

export default {
    data: new SlashCommandBuilder()
        .setName('review')
        .setDescription('Submit a customer review for Meraki Studios')

        .addIntegerOption(option =>
            option
                .setName('rating')
                .setDescription('Rate your experience from 1 to 5 stars')
                .setRequired(true)
                .setMinValue(1)
                .setMaxValue(5)
                .setAutocomplete(true)
        )

        .addStringOption(option =>
            option
                .setName('designer')
                .setDescription('Name of the designer who handled your order')
                .setRequired(true)
                .setMaxLength(100)
                .setAutocomplete(true)
        )

        .addStringOption(option =>
            option
                .setName('review')
                .setDescription('Write about your experience')
                .setRequired(true)
                .setMaxLength(1000)
        ),

    // Suggestions for the rating (1-5 stars, or just type the number) and the designer picker.
    async autocomplete(interaction) {
        const focused = interaction.options.getFocused(true);

        if (focused.name === 'rating') {
            const typed = String(focused.value ?? '').trim().toLowerCase();
            const matches = typed
                ? STAR_CHOICES.filter(choice =>
                    String(choice.value).startsWith(typed) || choice.name.toLowerCase().includes(typed))
                : STAR_CHOICES;
            return interaction.respond(matches.length ? matches : STAR_CHOICES);
        }

        if (focused.name === 'designer') {
            if (!interaction.guild) return interaction.respond([]);

            const raw = String(focused.value ?? '');
            const pickedIds = extractMentionIds(raw);
            const query = raw.replace(/<@!?\d+>/g, '').trim().toLowerCase();
            const designers = await getDesignerMembers(interaction.guild);

            const nameOf = id => {
                const member = interaction.guild.members.cache.get(id);
                return member ? memberName(member) : 'Unknown';
            };
            const pickedValue = pickedIds.map(id => `<@${id}>`).join(' ');
            const pickedNames = pickedIds.map(nameOf).join(', ');

            const choices = [];

            // Already picked someone? Offer to keep exactly what was picked.
            if (pickedIds.length && !query) {
                choices.push({ name: `✅ ${pickedNames}`.slice(0, 100), value: pickedValue });
            }

            if (pickedIds.length < MAX_DESIGNERS) {
                const matches = designers
                    .filter(member => !pickedIds.includes(member.id))
                    .filter(member => !query
                        || memberName(member).toLowerCase().includes(query)
                        || member.user.username.toLowerCase().includes(query))
                    .sort((a, b) => memberName(a).localeCompare(memberName(b)))
                    .slice(0, 25 - choices.length);

                for (const member of matches) {
                    const label = pickedIds.length
                        ? `${pickedNames} + ${memberName(member)}`
                        : memberName(member);
                    choices.push({
                        name: label.slice(0, 100),
                        value: `${pickedValue ? `${pickedValue} ` : ''}<@${member.id}>`,
                    });
                }
            }

            return interaction.respond(choices);
        }

        return interaction.respond([]);
    },

    async execute(interaction) {
        await interaction.deferReply({
            flags: MessageFlags.Ephemeral,
        });

        try {
            if (
                !interaction.guild ||
                !interaction.channel ||
                typeof interaction.channel.send !== 'function'
            ) {
                return interaction.editReply({
                    content: 'This command can only be used in a server text channel.',
                });
            }

            const pool = interaction.client.db?.db?.pool;

            if (!pool) {
                return interaction.editReply({
                    content: 'The database is currently unavailable.',
                });
            }

            const rating = interaction.options.getInteger('rating');
            const designerInput = interaction.options.getString('designer');
            const review = interaction.options.getString('review');

            if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
                return interaction.editReply({
                    content: 'Please choose a rating from 1 to 5 stars.',
                });
            }

            // The designer must be pinged, and everyone pinged must have the designer role.
            const designerIds = extractMentionIds(designerInput);

            if (designerIds.length === 0) {
                return interaction.editReply({
                    content: `You need to ping the designer who handled your order (someone with the <@&${DESIGNER_ROLE_ID}> role). Pick them from the list or type @ and their name.`,
                    allowedMentions: { parse: [] },
                });
            }

            if (designerIds.length > MAX_DESIGNERS) {
                return interaction.editReply({
                    content: `You can name up to ${MAX_DESIGNERS} designers.`,
                });
            }

            const designerMembers = await Promise.all(
                designerIds.map(id => interaction.guild.members.fetch(id).catch(() => null)),
            );
            const notDesigners = designerIds.filter(
                (id, index) => !designerMembers[index]?.roles.cache.has(DESIGNER_ROLE_ID),
            );

            if (notDesigners.length > 0) {
                return interaction.editReply({
                    content: `${notDesigners.map(id => `<@${id}>`).join(', ')} ${notDesigners.length === 1 ? "doesn't" : "don't"} have the <@&${DESIGNER_ROLE_ID}> role. Please ping the designer who handled your order.`,
                    allowedMentions: { parse: [] },
                });
            }

            // Only the pings are saved (extra typed text is dropped).
            const designer = designerIds.map(id => `<@${id}>`).join(' ');

            await ensureReviewTables(pool);

            const result = await pool.query(
                `INSERT INTO meraki_reviews
                    (guild_id, user_id, rating, review, designer, channel_id)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id, created_at`,
                [
                    interaction.guildId,
                    interaction.user.id,
                    rating,
                    review,
                    designer,
                    interaction.channelId,
                ]
            );

            const { id: reviewId, created_at: createdAt } = result.rows[0];

            const designers = await resolveDesignerInfo(interaction.guild, designer);

            // One message: banner, line, review, who/when, vote buttons, footer.
            const message = await interaction.channel.send(
                buildReviewMessage({
                    review: {
                        id: reviewId,
                        user_id: interaction.user.id,
                        rating,
                        review,
                        designer,
                        created_at: createdAt,
                    },
                    user: interaction.user,
                    votes: { up: 0, down: 0 },
                    designers,
                })
            );

            await pool.query(
                `UPDATE meraki_reviews
                 SET message_id = $1
                 WHERE id = $2`,
                [message.id, reviewId]
            );

            return interaction.editReply({
                content: 'Your review has been submitted. Thank you for choosing Meraki Studios!',
            });

        } catch (error) {
            console.error('Review command error:', error);

            return interaction.editReply({
                content: 'Something went wrong while submitting your review. Please try again.',
            });
        }
    },
};
