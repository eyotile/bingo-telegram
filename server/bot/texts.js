'use strict';

// Bot messages. Amharic and Afaan Oromo should be reviewed by a native speaker before launch.
const TEXTS = {
  en: {
    depositApproved: (amount, balance) => `✅ Deposit approved: ${amount} Birr.\nBalance: ${balance} Birr`,
    depositRejected: txn => `❌ Deposit ${txn} was not approved.\nContact support if you think this is a mistake.`,
    referralPaid: amount => `🎁 Your friend made their first deposit. ${amount} Birr was added to your bonus wallet.`,
    withdrawalSent: (amount, method, account) => `✅ Withdrawal sent: ${amount} Birr to ${method} ${account}.`,
    withdrawalDeclined: amount => `↩️ Your withdrawal of ${amount} Birr was declined and the money is back in your balance.`,
    welcome: name => `👋 Welcome to {brand}, ${name}!\n\nPlay live Bingo with real players. Every draw is fair and can be checked after the game.`,
    sharePhone: 'To create your account, please share your phone number with the button below.',
    sharePhoneButton: '📱 Share phone number',
    sharePhoneBonus: amount => `🎁 Share your phone number and get ${amount} Birr welcome bonus to play with.`,
    welcomeBonusAdded: amount => `🎁 ${amount} Birr welcome bonus was added to your bonus wallet. Good luck!`,
    phoneSaved: '✅ Phone number saved. You are ready to play!',
    phoneNotYours: 'Please share your own phone number using the button.',
    phoneInvalid: 'This phone number could not be read. Please share it again with the button, or contact support.',
    menu: 'Choose an option:',
    playPrompt: '🏠 {brand} Bingo is ready. Tap the button to start playing 👇',
    play: '🎮 Play Bingo',
    deposit: '💰 Deposit',
    withdraw: '💸 Withdraw',
    balance: '👛 Balance',
    invite: '🎁 Invite friends',
    support: '🆘 Support',
    language: '🌐 Language',
    balanceText: (main, bonus) => `👛 Main wallet: ${main} Birr\n🎁 Bonus wallet: ${bonus} Birr\n\nMain wallet money can be withdrawn. Bonus money can only be played.`,
    inviteText: (link, bonus) => `🎁 Invite friends with your link. When a friend makes their first deposit you get ${bonus} Birr in your bonus wallet.\n\n${link}`,
    chooseLanguage: 'Choose your language:',
    languageSaved: '✅ Language changed.',
    noWebApp: 'The game is not available yet. Please try again later.',
    banned: 'Your account is suspended. Contact support.',
    help: 'Commands:\n/play — open the game\n/balance — your balance\n/deposit — add money\n/withdraw — cash out\n/invite — invite friends\n/language — change language'
  },
  am: {
    depositApproved: (amount, balance) => `✅ ገንዘብዎ ገብቷል፦ ${amount} ብር።\nቀሪ ሂሳብ፦ ${balance} ብር`,
    depositRejected: txn => `❌ የገንዘብ ማስገቢያ ${txn} አልጸደቀም።\nስህተት ነው ብለው ካሰቡ ድጋፍ ያግኙ።`,
    referralPaid: amount => `🎁 የጋበዙት ጓደኛ የመጀመሪያ ገንዘቡን አስገብቷል። ${amount} ብር በቦነስ ሂሳብዎ ላይ ተጨምሯል።`,
    withdrawalSent: (amount, method, account) => `✅ ${amount} ብር ወደ ${method} ${account} ተልኳል።`,
    withdrawalDeclined: amount => `↩️ የ${amount} ብር የማውጣት ጥያቄዎ አልተፈቀደም፤ ገንዘቡ ወደ ሂሳብዎ ተመልሷል።`,
    welcome: name => `👋 እንኳን ወደ {brand} በደህና መጡ፣ ${name}!\n\nከእውነተኛ ተጫዋቾች ጋር የቀጥታ ቢንጎ ይጫወቱ። እያንዳንዱ እጣ ፍትሃዊ ነው፤ ከጨዋታው በኋላ ማረጋገጥ ይቻላል።`,
    sharePhone: 'አካውንት ለመክፈት ከታች ባለው ቁልፍ ስልክ ቁጥርዎን ያጋሩ።',
    sharePhoneButton: '📱 ስልክ ቁጥር ያጋሩ',
    sharePhoneBonus: amount => `🎁 ስልክ ቁጥርዎን ያጋሩና ለመጫወት የ${amount} ብር የእንኳን ደህና መጡ ቦነስ ያግኙ።`,
    welcomeBonusAdded: amount => `🎁 የ${amount} ብር የእንኳን ደህና መጡ ቦነስ በቦነስ ሂሳብዎ ላይ ተጨምሯል። መልካም እድል!`,
    phoneSaved: '✅ ስልክ ቁጥርዎ ተመዝግቧል። መጫወት ይችላሉ!',
    phoneNotYours: 'እባክዎ በቁልፉ የራስዎን ስልክ ቁጥር ያጋሩ።',
    phoneInvalid: 'ስልክ ቁጥሩን ማንበብ አልተቻለም። እባክዎ በቁልፉ እንደገና ያጋሩ ወይም ድጋፍን ያግኙ።',
    menu: 'ይምረጡ፦',
    playPrompt: '🏠 {brand} ቢንጎ ዝግጁ ነው። ለመጫወት ከታች ያለውን ቁልፍ ይጫኑ 👇',
    play: '🎮 ቢንጎ ይጫወቱ',
    deposit: '💰 ገንዘብ ያስገቡ',
    withdraw: '💸 ገንዘብ ያውጡ',
    balance: '👛 ቀሪ ሂሳብ',
    invite: '🎁 ጓደኛ ይጋብዙ',
    support: '🆘 እርዳታ',
    language: '🌐 ቋንቋ',
    balanceText: (main, bonus) => `👛 ዋና ቦርሳ፦ ${main} ብር\n🎁 የቦነስ ቦርሳ፦ ${bonus} ብር\n\nየዋና ቦርሳ ገንዘብ ማውጣት ይቻላል። የቦነስ ገንዘብ ለጨዋታ ብቻ ነው።`,
    inviteText: (link, bonus) => `🎁 በሊንክዎ ጓደኞችን ይጋብዙ። ጓደኛዎ የመጀመሪያ ገንዘብ ሲያስገባ ${bonus} ብር ወደ ቦነስ ቦርሳዎ ይገባል።\n\n${link}`,
    chooseLanguage: 'ቋንቋ ይምረጡ፦',
    languageSaved: '✅ ቋንቋ ተቀይሯል።',
    noWebApp: 'ጨዋታው ገና አልተዘጋጀም። እባክዎ ቆይተው ይሞክሩ።',
    banned: 'አካውንትዎ ታግዷል። እርዳታ ያግኙ።',
    help: 'ትዕዛዞች፦\n/play — ጨዋታውን ክፈት\n/balance — ቀሪ ሂሳብ\n/deposit — ገንዘብ አስገባ\n/withdraw — ገንዘብ አውጣ\n/invite — ጓደኛ ጋብዝ\n/language — ቋንቋ ቀይር'
  },
  om: {
    depositApproved: (amount, balance) => `✅ Maallaqni galchitan mirkanaa’eera: ${amount} Birr.\nHaftee: ${balance} Birr`,
    depositRejected: txn => `❌ Galchiin ${txn} hin mirkanoofne.\nDogoggora yoo ta’e gargaarsa quunnamaa.`,
    referralPaid: amount => `🎁 Hiriyaan keessan yeroo jalqabaaf maallaqa galcheera. ${amount} Birr korojoo boonasii keessanitti dabalameera.`,
    withdrawalSent: (amount, method, account) => `✅ ${amount} Birr gara ${method} ${account} ergameera.`,
    withdrawalDeclined: amount => `↩️ Gaaffiin baasii ${amount} Birr hin fudhatamne; maallaqni haftee keessanitti deebi’eera.`,
    welcome: name => `👋 Baga gara {brand} dhuftan, ${name}!\n\nBingoo kallattii taphattoota dhugaa wajjin taphadhaa. Lakkoofsi hundi haqa qaba; tapha booda mirkaneessuun ni danda'ama.`,
    sharePhone: 'Herrega banuuf, qabduu armaan gadii fayyadamuun lakkoofsa bilbilaa keessan qoodaa.',
    sharePhoneButton: '📱 Lakkoofsa bilbilaa qoodi',
    sharePhoneBonus: amount => `🎁 Lakkoofsa bilbilaa keessan qoodaatii boonasii baga nagaan dhuftanii Birrii ${amount} taphachuuf argadhaa.`,
    welcomeBonusAdded: amount => `🎁 Boonasiin baga nagaan dhuftanii Birrii ${amount} herrega boonasii keessanitti dabalameera. Carraa gaarii!`,
    phoneSaved: '✅ Lakkoofsi bilbilaa galmaa\'eera. Taphachuu dandeessu!',
    phoneNotYours: 'Maaloo qabduu fayyadamuun lakkoofsa bilbilaa keessan qoodaa.',
    phoneInvalid: 'Lakkoofsi bilbilaa kun dubbifamuu hin dandeenye. Maaloo qabduu fayyadamuun irra deebi\'aa qoodaa, ykn deeggarsa quunnamaa.',
    menu: 'Filadhaa:',
    playPrompt: '🏠 {brand} Bingoon qophiidha. Taphachuuf qabduu armaan gadii tuqaa 👇',
    play: '🎮 Bingoo taphadhu',
    deposit: '💰 Maallaqa galchi',
    withdraw: '💸 Maallaqa baasi',
    balance: '👛 Haftee',
    invite: '🎁 Hiriyoota affeeri',
    support: '🆘 Gargaarsa',
    language: '🌐 Afaan',
    balanceText: (main, bonus) => `👛 Korojoo guddaa: ${main} Birr\n🎁 Korojoo boonasii: ${bonus} Birr\n\nMaallaqni korojoo guddaa ni baafama. Boonasiin taphaaf qofa.`,
    inviteText: (link, bonus) => `🎁 Liinkii keessaniin hiriyoota affeeraa. Hiriyaan keessan yeroo jalqabaaf maallaqa yoo galche, ${bonus} Birr korojoo boonasii keessanitti dabalama.\n\n${link}`,
    chooseLanguage: 'Afaan filadhaa:',
    languageSaved: '✅ Afaan jijjiirameera.',
    noWebApp: 'Taphni ammaaf hin qophoofne. Booda yaalaa.',
    banned: 'Herregni keessan dhorkameera. Gargaarsa quunnamaa.',
    help: 'Ajajawwan:\n/play — tapha bani\n/balance — haftee\n/deposit — maallaqa galchi\n/withdraw — maallaqa baasi\n/invite — hiriyoota affeeri\n/language — afaan jijjiiri'
  }
};

function texts(language, brand) {
  const t = TEXTS[language] || TEXTS.am;
  return new Proxy(t, {
    get(target, key) {
      const value = target[key] ?? TEXTS.en[key];
      if (typeof value === 'string') return value.replaceAll('{brand}', brand);
      if (typeof value === 'function') return (...args) => value(...args).replaceAll('{brand}', brand);
      return value;
    }
  });
}

module.exports = { texts, TEXTS };
