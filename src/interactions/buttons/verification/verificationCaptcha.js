import {
    handleCaptchaEnterButton,
    handleCaptchaNewButton,
    CAPTCHA_ENTER_ID,
    CAPTCHA_NEW_ID,
} from '../../../handlers/verificationButtons.js';

export default [
    { name: CAPTCHA_ENTER_ID, execute: handleCaptchaEnterButton },
    { name: CAPTCHA_NEW_ID, execute: handleCaptchaNewButton },
];
