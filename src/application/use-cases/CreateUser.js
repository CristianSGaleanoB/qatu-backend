import UserRepository from '../repositories/UserRepository.js';

class CreateUser {
  constructor() {
    this.userRepository = UserRepository;
  }

  async execute({ iamId, email, fullName }) {
    const existingUser = await this.userRepository.findByIamId(iamId);
    if (existingUser) {
      return existingUser;
    }
    const newUser = await this.userRepository.create({
      iamId,
      email,
      fullName,
      // Default role is 'buyer' as per User model
      // emailVerified is false by default
    });
    return newUser;
  }
}

export default new CreateUser();
