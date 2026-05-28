import { faker } from "@faker-js/faker";
import { hashPassword } from "../auth/password.js";
import { prisma } from "../db/prisma.js";

const avatar = (seed: string) =>
  `https://api.dicebear.com/9.x/personas/svg?seed=${encodeURIComponent(seed)}&backgroundColor=b6e3f4,c0aede,d1d4f9`;

const demoUsers = [
  {
    email: "user1@example.com",
    password: "pass123",
    firstName: "Alex",
    lastName: "Reed",
    about: "Frontend engineer, tea fan, biking after work",
  },
  {
    email: "user2@example.com",
    password: "pass123",
    firstName: "Jamie",
    lastName: "Cox",
    about: "Backend engineer, gaming, weekend hikes",
  },
];

const templates = [
  [
    "Ready for review",
    "Looking now",
    "The realtime flow feels much better",
    "Nice, I will clean up the last test",
  ],
  [
    "Can we ship the profile update today?",
    "Yes, after the upload limit check",
    "Done",
    "Great",
  ],
  [
    "Planning tomorrow?",
    "Morning works",
    "I'll bring the API notes",
    "Perfect",
  ],
];

async function createUser(input: (typeof demoUsers)[number]) {
  const password = await hashPassword(input.password);
  return prisma.user.create({
    data: {
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      about: input.about,
      avatar: avatar(`${input.firstName}-${input.lastName}`),
      passwordHash: password.hash,
      passwordAlgorithm: password.algorithm,
      isOnline: faker.datatype.boolean(),
      lastSeen: faker.date.recent(),
    },
  });
}

async function createChat(
  users: Awaited<ReturnType<typeof createUser>>[],
  name?: string,
) {
  const chat = await prisma.chat.create({
    data: {
      name,
      isGroup: users.length > 2,
      members: {
        create: users.map((user, index) => ({
          userId: user.id,
          role: index === 0 ? "OWNER" : "MEMBER",
        })),
      },
    },
  });

  const chosen = faker.helpers.arrayElement(templates);
  for (const [index, content] of chosen.entries()) {
    await prisma.message.create({
      data: {
        chatId: chat.id,
        senderId: users[index % users.length].id,
        content,
        type: "TEXT",
        status: "SENT",
        createdAt: new Date(
          Date.now() - (chosen.length - index) * 1000 * 60 * 20,
        ),
      },
    });
  }

  const last = await prisma.message.findFirst({
    where: { chatId: chat.id },
    orderBy: { createdAt: "desc" },
  });
  await prisma.chat.update({
    where: { id: chat.id },
    data: { lastMessageAt: last?.createdAt ?? new Date() },
  });
}

async function main() {
  const nodeEnv = process.env.NODE_ENV ?? "development";
  const destructiveSeedAllowed =
    nodeEnv === "development" ||
    nodeEnv === "test" ||
    process.env.ALLOW_DESTRUCTIVE_SEED === "true";

  if (!destructiveSeedAllowed) {
    throw new Error(
      "Refusing to run destructive seed outside development without ALLOW_DESTRUCTIVE_SEED=true",
    );
  }

  await prisma.message.deleteMany();
  await prisma.chatMember.deleteMany();
  await prisma.chat.deleteMany();
  await prisma.user.deleteMany();

  const demos = [];
  for (const input of demoUsers) demos.push(await createUser(input));

  const starters = [];
  for (const name of [
    ["Taylor", "Hill"],
    ["Casey", "Park"],
    ["Jordan", "Gray"],
    ["Riley", "Black"],
    ["Morgan", "Blue"],
  ]) {
    starters.push(
      await createUser({
        email: faker.internet
          .email({ firstName: name[0], lastName: name[1] })
          .toLowerCase(),
        password: "pass123",
        firstName: name[0],
        lastName: name[1],
        about: faker.person.bio(),
      }),
    );
  }

  for (const demo of demos) {
    for (const starter of starters) await createChat([demo, starter]);
  }

  await createChat([...demos, ...starters.slice(0, 3)], "Product Room");
  await createChat([demos[0], ...starters.slice(2, 5)], "Design Review");

  console.log("Demo accounts");
  for (const user of demoUsers) {
    console.log(`${user.email} / ${user.password}`);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
