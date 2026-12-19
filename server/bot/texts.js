'use strict';

// Bot messages. Amharic and Afaan Oromo should be reviewed by a native speaker before launch.
const TEXTS = {
  en: {
    welcome: name => `👋 Welcome to {brand}, ${name}!\n\nPlay live Bingo with real players. Every draw is fair and can be checked after the game.`,
    sharePhone: 'To create your account, please share your phone number with the button below.',
    sharePhoneButton: '📱 Share phone number',
    phoneSaved: '✅ Phone number saved. You are ready to play!',
    phoneNotYours: 'Please share your own phone number using the button.',
    phoneInvalid: 'This phone number could not be read. Please share it again with the button, or contact support.',
    menu: 'Choose an option:',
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
    welcome: name => `👋 እንኳን ወደ {brand} በደህና መጡ፣ ${name}!\n\nከእውነተኛ ተጫዋቾች ጋር የቀጥታ ቢንጎ ይጫወቱ። እያንዳንዱ እጣ ፍትሃዊ ነው፤ ከጨዋታው በኋላ ማረጋገጥ ይቻላል።`,
    sharePhone: 'አካውንት ለመክፈት ከታች ባለው ቁልፍ ስልክ ቁጥርዎን ያጋሩ።',
    sharePhoneButton: '📱 ስልክ ቁጥር ያጋሩ',
    phoneSaved: '✅ ስልክ ቁጥርዎ ተመዝግቧል። መጫወት ይችላሉ!',
    phoneNotYours: 'እባክዎ በቁልፉ የራስዎን ስልክ ቁጥር ያጋሩ።',
    phoneInvalid: 'ስልክ ቁጥሩን ማንበብ አልተቻለም። እባክዎ በቁልፉ እንደገና ያጋሩ ወይም ድጋፍን ያግኙ።',
    menu: 'ይምረጡ፦',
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
    welcome: name => `👋 Baga gara {brand} dhuftan, ${name}!\n\nBingoo kallattii taphattoota dhugaa wajjin taphadhaa. Lakkoofsi hundi haqa qaba; tapha booda mirkaneessuun ni danda'ama.`,
    sharePhone: 'Herrega banuuf, qabduu armaan gadii fayyadamuun lakkoofsa bilbilaa keessan qoodaa.',
    sharePhoneButton: '📱 Lakkoofsa bilbilaa qoodi',
    phoneSaved: '✅ Lakkoofsi bilbilaa galmaa\'eera. Taphachuu dandeessu!',
    phoneNotYours: 'Maaloo qabduu fayyadamuun lakkoofsa bilbilaa keessan qoodaa.',
    phoneInvalid: 'Lakkoofsi bilbilaa kun dubbifamuu hin dandeenye. Maaloo qabduu fayyadamuun irra deebi\'aa qoodaa, ykn deeggarsa quunnamaa.',
    menu: 'Filadhaa:',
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
