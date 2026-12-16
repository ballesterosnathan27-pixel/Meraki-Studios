
import {
    SlashCommandBuilder,
    MessageFlags,
} from 'discord.js';
import { buildReviewMessage, ensureReviewTables } from '../../../services/reviewService.js';

// The designer you pick must be a member who has this role.
const DESIGNER_ROLE_ID = '1572961140332560424';

function memberHasRole(member, roleId) {
    if (!member?.roles) return false;
    // A full GuildMember has roles.cache; a partial one has a plain array of role ids.
    return Array.isArray(member.roles)
        ? member.roles.includes(roleId)
        : Boolean(member.roles.cache?.has(roleId));
}


// Cached list of members that have the designer role (refreshed every 60 seconds).
let designerCache = { guildId: null, at: 0, members: [] };

async function getDesigners(guild) {
    const fresh = designerCache.guildId === guild.id && Date.now() - designerCache.at < 60_000;
    if (!fresh) {
        await guild.members.fetch().catch(() => null);
        const role = guild.roles.cache.get(DESIGNER_ROLE_ID);
        designerCache = {
            guildId: guild.id,
            at: Date.now(),
            members: role ? [...role.members.values()].filter(m => !m.user.bot) : [],
        };
    }
    return designerCache.members;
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
                // Pick from the list, or type the number (typing "4" narrows the list to 4 Stars).
                .addChoices(
                    { name: '⭐ 1 Star', value: 1 },
                    { name: '⭐⭐ 2 Stars', value: 2 },
                    { name: '⭐⭐⭐ 3 Stars', value: 3 },
                    { name: '⭐⭐⭐⭐ 4 Stars', value: 4 },
                    { name: '⭐⭐⭐⭐⭐ 5 Stars', value: 5 },
                )
        )

        // Designer: a dropdown that only lists members who have the designer role.
        .addStringOption(option =>
            option
                .setName('designer')
                .setDescription('Pick the designer who handled your order')
                .setRequired(true)
                .setAutocomplete(true)
        )

        .addStringOption(option =>
            option
                .setName('review')
                .setDescription('Write about your experience')
                .setRequired(true)
                .setMaxLength(1000)
        ),

    // Shows only members with the designer role while the customer types.
    async autocomplete(interaction) {
        try {
            if (!interaction.guild) return await interaction.respond([]);

            const query = interaction.options.getFocused().toLowerCase();
            const designers = await getDesigners(interaction.guild);

            const choices = designers
                .filter(m =>
                    m.displayName.toLowerCase().includes(query) ||
                    m.user.username.toLowerCase().includes(query))
                .sort((a, b) => a.displayName.localeCompare(b.displayName))
                .slice(0, 25)
                .map(m => ({
                    name: `${m.displayName} (@${m.user.username})`.slice(0, 100),
                    value: m.id,
                }));

            await interaction.respond(choices);
        } catch {
            await interaction.respond([]).catch(() => {});
        }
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

            // The designer must be a member of this server who has the designer role.
            const designerId = interaction.options.getString('designer', true).trim();

            if (!/^\d{15,25}$/.test(designerId)) {
                return interaction.editReply({
                    content: 'Please pick the designer from the list that appears when you click the designer option.',
                });
            }

            const designerMember = await interaction.guild.members
                .fetch(designerId)
                .catch(() => null);

            if (!memberHasRole(designerMember, DESIGNER_ROLE_ID)) {
                return interaction.editReply({
                    content: `Please ping a designer. The person you choose must have the <@&${DESIGNER_ROLE_ID}> role.`,
                });
            }

            await ensureReviewTables(pool);

            const rating = interaction.options.getInteger('rating', true);
            const designer = `<@${designerId}>`;
            const review = interaction.options.getString('review', true);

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
