/**
 * templates.mjs: ready-made contests to start from. Each only fills in the form;
 * the organiser can change all of it. They are suggestions of our own, not any
 * society's official rules, and the page says so.
 *
 * Each criterion is [name, share of the points out of 100, what to look for].
 */
export const TEMPLATES = [
  { id: 'cakes', name: 'Cakes', title: 'Village cake contest', criteria: [
    ['Taste', 50, 'Flavour, and how good it is to eat.'],
    ['Looks', 30, 'Neat, even and tempting.'],
    ['Originality', 20, 'A fresh idea, or a twist on an old one.']] },
  { id: 'cook-off', name: 'Cook-off', title: 'Chilli cook-off', criteria: [
    ['Taste', 50, 'Balanced flavour that makes you want more.'],
    ['Texture', 20, 'Cooked just right.'],
    ['Smell', 15, 'Inviting before the first bite.'],
    ['Looks', 15, 'Served with care.']] },
  { id: 'produce', name: 'Flowers and vegetables', title: 'Summer produce show', criteria: [
    ['Condition', 40, 'Fresh, and free of marks and pests.'],
    ['Matching', 30, 'Alike in size, shape and colour.'],
    ['Display', 30, 'Clean and well set out.']] },
  { id: 'talent', name: 'Talent show', title: 'Talent night', sitOut: true, criteria: [
    ['Skill', 40, 'How well it is done, and how hard it is.'],
    ['Performance', 40, 'Confidence, and holding the audience.'],
    ['Originality', 20, 'Something of their own.']] },
  { id: 'fancy-dress', name: 'Fancy dress', title: 'Fancy dress parade', sitOut: true, criteria: [
    ['Costume', 50, 'Care and effort in how it is put together.'],
    ['Originality', 30, 'A clever or surprising idea.'],
    ['In character', 20, 'How well they play the part.']] },
  { id: 'dogs', name: 'Fun dog show', title: 'Fun dog show', sitOut: true, criteria: [
    ['Behaviour', 40, 'Calm, friendly and listening.'],
    ['Teamwork', 30, 'How well dog and handler work together.'],
    ['Charm', 30, 'The one you would take home.']] },
  { id: 'photos', name: 'Photos and art', title: 'Photo competition', notes: true, criteria: [
    ['Impact', 40, 'Does it make you stop and look?'],
    ['Skill', 30, 'How well it is made.'],
    ['Idea', 30, 'What it says, and how freshly.']] },
  { id: 'cars', name: 'Car show', title: 'Classic car show', criteria: [
    ['Bodywork', 40, 'Paint, panels and trim.'],
    ['Interior', 25, 'Seats, dashboard and carpets.'],
    ['Engine bay', 20, 'Clean, tidy and complete.'],
    ['Presentation', 15, 'Care in the small details.']] },
  { id: 'science', name: 'Science fair', title: 'School science fair', sitOut: true, notes: true, criteria: [
    ['Question', 20, 'Clear, and worth asking.'],
    ['Method', 30, 'A fair test, carefully done.'],
    ['Results', 30, 'Shown clearly, and they support the conclusion.'],
    ['Explaining', 20, 'They understand it and can tell you about it.']] },
];
