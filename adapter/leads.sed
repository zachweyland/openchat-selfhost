/^const ASKS_FOR_PERSON = \[/i\
/** Someone leaving an email address or phone number is a lead. It goes to a person. */\
const LEAD_CONTACT = [/[^\\s@]+@[^\\s@]+\\.[a-z]{2,}/i, /(?:\\+?\\d[\\s().-]{0,3}){10,15}(?!\\d)/];\
const LEAD_THANKS = "Thanks, we've got it. Someone from our team will get back to you soon.";\

/^const ASKS_FOR_PERSON = \[/a\
  ...LEAD_CONTACT,
s/content: c\.handoverMessage ?? HANDOVER_TEXT, custom: c\.handoverMessage !== null/content: c.handoverMessage \&\& LEAD_CONTACT.some((p) => p.test(c.content)) ? LEAD_THANKS : (c.handoverMessage ?? HANDOVER_TEXT), custom: c.handoverMessage !== null/
