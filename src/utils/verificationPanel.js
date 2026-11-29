// verificationPanel.js
// One shared place that builds the verification panel (banner on top, title, text, button).
// verification.js and the dashboard both use this, so every setting is always applied.
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    SeparatorBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
} from 'discord.js';
import { botConfig, getColor } from '../config/bot.js';

export const DEFAULT_TITLE = 'Server Verification';

export function isValidBannerUrl(value) {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value.trim());
        return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
        return false;
    }
}

/** Makes a title safe to show: one line, trimmed, never empty. */
export function cleanTitle(value) {
    const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
    return cleaned || DEFAULT_TITLE;
}

/**
 * Returns the payload for channel.send() or message.edit().
 * Layout (top to bottom): banner image, line, title, message text, verify button, footer image.
 * Pass { forEdit: true } when editing an older panel that used the previous embed style.
 */
export function buildVerificationPanel(cfg = {}, { forEdit = false } = {}) {
    const container = new ContainerBuilder().setAccentColor(getColor('success'));

    // 1) Banner image on top, with a thin line under it
    if (isValidBannerUrl(cfg.banner)) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(cfg.banner.trim()),
            ),
        );
        container.addSeparatorComponents(
            new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
        );
    }

    const title = cleanTitle(cfg.title);
    const message = cfg.message || botConfig.verification.defaultMessage;
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### ${title}\n${message}`),
    );

    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small),
    );

    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('verify_user')
                .setLabel(cfg.buttonText || botConfig.verification.defaultButtonText)
                .setStyle(ButtonStyle.Success)
                .setEmoji('✅'),
        ),
    );

    // 4) Optional footer image after the button
    if (isValidBannerUrl(cfg.footerImage)) {
        container.addSeparatorComponents(
            new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small),
        );
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(cfg.footerImage.trim()),
            ),
        );
    }

    const payload = {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
    };

    // An older panel was a normal embed message; clear the old embed/text when editing it.
    if (forEdit) {
        payload.content = null;
        payload.embeds = [];
    }

    return payload;
}
