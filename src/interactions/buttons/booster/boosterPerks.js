import { handlePerksButton, PERKS_BUTTON_ID } from '../../../services/boosterService.js';

export default {
    name: PERKS_BUTTON_ID,
    execute: handlePerksButton,
};
